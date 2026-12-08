// Connecta l'app amb Firebase (Firestore). No cal tocar res d'aquest fitxer.
import { firebaseConfig } from './firebase-config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.12.0/firebase-app.js';
import { initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, collection, setDoc, deleteDoc, onSnapshot } from 'https://www.gstatic.com/firebasejs/12.12.0/firebase-firestore.js';

// Clau de la casa: ve a l'enllaç (#casa=...) o es crea la primera vegada.
const fromHash = (location.hash.match(/casa=([A-Za-z0-9_-]{20,})/) || [])[1];
let key = fromHash;
try { key = key || localStorage.getItem('casa'); } catch (_) {}
const newKey = () => {
  const a = new Uint8Array(18); crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const useKey = k => { try { localStorage.setItem('casa', k); } catch (_) {} location.hash = 'casa=' + k; location.reload(); };

if (!key) {
  // Sense clau: no creem una casa nova sense preguntar (p. ex. l'app de la pantalla d'inici de l'iPhone).
  const box = document.createElement('div');
  box.id = 'casaBox';
  box.innerHTML = `<style>#casaBox{position:fixed;inset:0;z-index:20;background:var(--bg);display:grid;place-items:center;padding:24px}
  #casaBox>div{max-width:420px;width:100%}#casaBox h2{font-size:22px;margin-bottom:8px}#casaBox p{color:var(--mute);margin:0 0 14px}
  #casaBox input{margin-bottom:8px}#casaBox .btn{width:100%;margin-bottom:8px}#casaBox .err{color:var(--t);font-size:13px;min-height:1.2em}</style>
  <div><h2>Benvingut a Plats i compra</h2><p>Si t'han enviat l'enllaç d'una llista per compartir-la, enganxa'l aquí. Només cal fer-ho una vegada.</p>
  <input id="casaIn" placeholder="https://…#casa=…" aria-label="Enllaç de casa"><div class="err" id="casaErr"></div>
  <button class="btn" id="casaOk">Entra</button>
  <p style="margin-top:18px">O bé crea la teva pròpia llista, només per a tu i la gent que convidis:</p><button class="btn ghost" id="casaNew">Crea una llista nova</button></div>`;
  document.body.appendChild(box);
  box.querySelector('#casaOk').onclick = () => {
    const v = box.querySelector('#casaIn').value.trim();
    const m = v.match(/casa=([A-Za-z0-9_-]{20,})/) || v.match(/^([A-Za-z0-9_-]{20,})$/);
    if (m) useKey(m[1]); else box.querySelector('#casaErr').textContent = "Aquest enllaç no conté cap clau de casa.";
  };
  box.querySelector('#casaNew').onclick = () => useKey(newKey());
  throw new Error('sense clau');
}
try { localStorage.setItem('casa', key); } catch (_) {}
if (!fromHash) history.replaceState(null, '', '#casa=' + key);
window.__casa = key;

const CODES = { 'permission-denied': 'invalid_argument', 'unavailable': 'unavailable', 'resource-exhausted': 'resource_exhausted' };
const err = e => ({ code: CODES[e && e.code] || 'other', message: String((e && e.message) || e) });
const report = e => { if (window.__dbError) window.__dbError(err(e)); };

try {
  if (!firebaseConfig.projectId || /POSA/.test(firebaseConfig.apiKey)) throw new Error('config');
  const app = initializeApp(firebaseConfig);
  let fs;
  try { fs = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }); }
  catch (_) { fs = getFirestore(app); }
  const P = p => `cases/${key}/${p}`;
  const snapDoc = s => ({ id: s.id, exists: s.exists(), data: () => s.data(), metadata: s.metadata });
  // Bústia de propostes: es pot escriure però no llegir (només des de la consola de Firebase).
  window.__propose = (text, nom) => {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const data = { text, t: Date.now(), ...(nom ? { nom } : {}) };
    return Promise.race([
      setDoc(doc(fs, 'propostes', id), data),
      new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 15000))
    ]);
  };
  // Lectura de tiquets amb Gemini (Firebase AI Logic), protegida amb App Check. Només es carrega quan es fa servir.
  const SDK = 'https://www.gstatic.com/firebasejs/12.12.0/';
  const RECAPTCHA_KEY = '6Lc9kUIuAAAAAJMv1r5rk6kE9byySyJbyhdNn6pz';
  // El primer és ràpid (uns 3 s); el segon només s'usa si el primer deixa d'existir.
  const MODELS = ['gemini-flash-lite-latest', 'gemini-flash-latest'];
  const PROMPT = `You read photos of Spanish/Catalan supermarket receipts. Return ONLY JSON with this shape:
{"super": string|null, "data": "YYYY-MM-DD"|null, "items": [{"original": string, "nom": string, "quantitat": number|null, "preu_unitari": number|null, "preu_total": number}]}
Rules:
- "super": the shop/chain name as people say it (e.g. "Mercadona", "Lidl", "Bonpreu", "Condis", "Caprabo", "Carrefour"), or null.
- "data": purchase date, or null if not readable.
- One item per purchased product line. Skip totals, subtotals, taxes (IVA), payment, change, bags only if they are not products, loyalty points and headers.
- "original": the product description as printed, without the leading quantity and without the price.
- "nom": a short, generic product name in Catalan, capitalised, without brand or size (e.g. "LECHE ENTERA HACENDADO 1L" -> "Llet", "PAPEL HIGIENICO 12R" -> "Paper higiènic").
- "quantitat": number of units (or kilos for weighed products) if shown, else null.
- "preu_unitari": price per unit (or per kilo) in euros if shown or computable, else null.
- "preu_total": amount paid for that line in euros, after any discount printed right under it.
- Use dot as decimal separator. If the image is not a receipt, return {"super":null,"data":null,"items":[]}.`;
  let appCheckReady = false;
  window.__scanReceipt = async (b64, mime) => {
    const [ac, aiMod] = await Promise.all([import(SDK + 'firebase-app-check.js'), import(SDK + 'firebase-ai.js')]);
    if (!appCheckReady) {
      ac.initializeAppCheck(app, { provider: new ac.ReCaptchaEnterpriseProvider(RECAPTCHA_KEY), isTokenAutoRefreshEnabled: true });
      appCheckReady = true;
    }
    const ai = aiMod.getAI(app, { backend: new aiMod.GoogleAIBackend() });
    let last;
    for (const m of MODELS) {
      try {
        const model = aiMod.getGenerativeModel(ai, { model: m, generationConfig: { responseMimeType: 'application/json', temperature: 0 } });
        const r = await Promise.race([model.generateContent([PROMPT, { inlineData: { data: b64, mimeType: mime } }]),
          new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 60000))]);
        const t = r.response.text().replace(/^```(json)?|```$/g, '').trim();
        return JSON.parse(t);
      } catch (e) {
        last = e;
        if (!/not.?found|404|not supported|unsupported|is not available/i.test(String(e && e.message || e))) break;
      }
    }
    throw last;
  };
  window.__setDb({
    // Les escriptures queden guardades al mòbil i s'envien quan hi ha connexió.
    doc: p => {
      const r = doc(fs, P(p));
      return {
        set: d => { setDoc(r, d).catch(report); return Promise.resolve(); },
        delete: () => { deleteDoc(r).catch(report); return Promise.resolve(); },
        onSnapshot: (n, x) => onSnapshot(r, { includeMetadataChanges: true }, s => n(snapDoc(s)), e => x && x(err(e)))
      };
    },
    collection: p => ({
      onSnapshot: (n, x) => onSnapshot(collection(fs, P(p)), { includeMetadataChanges: true },
        s => n({ docs: s.docs.map(snapDoc), size: s.size, empty: s.empty, metadata: s.metadata }), e => x && x(err(e)))
    })
  });
} catch (e) {
  console.warn('Firebase no configurat:', e);
  window.__setDb(null);
}
