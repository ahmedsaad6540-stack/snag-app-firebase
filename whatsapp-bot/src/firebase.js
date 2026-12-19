import admin from "firebase-admin"
import { initializeApp as initClientApp, getApps as getClientApps } from "firebase/app"
import {
  getFirestore as getClientFirestore,
  collection as cCollection,
  doc as cDoc,
  getDoc as cGetDoc,
  getDocs as cGetDocs,
  addDoc as cAddDoc,
  setDoc as cSetDoc,
  updateDoc as cUpdateDoc,
  onSnapshot as cOnSnapshot,
  query as cQuery,
  where as cWhere,
  writeBatch as cWriteBatch,
  serverTimestamp as cServerTimestamp,
  increment as cIncrement,
  arrayUnion as cArrayUnion,
} from "firebase/firestore"
import fs from "node:fs"
import path from "node:path"

let dbInstance = null
let activeMode = null // "admin" | "client"

function stripUndefined(val) {
  if (val === undefined) return undefined
  if (val === null || typeof val !== "object") return val
  // Preserve Firestore FieldValue sentinels & Date instances
  if (val instanceof Date) return val
  const proto = Object.getPrototypeOf(val)
  if (proto !== Object.prototype && proto !== null && !Array.isArray(val)) return val
  if (Array.isArray(val)) return val.map(stripUndefined).filter((x) => x !== undefined)
  const out = {}
  for (const [k, v] of Object.entries(val)) {
    if (v !== undefined) out[k] = stripUndefined(v)
  }
  return out
}

function loadWebFirebaseConfig() {
  if (process.env.VITE_FIREBASE_API_KEY && process.env.VITE_FIREBASE_PROJECT_ID) {
    return {
      apiKey: process.env.VITE_FIREBASE_API_KEY,
      authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN,
      projectId: process.env.VITE_FIREBASE_PROJECT_ID,
      storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET,
      messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
      appId: process.env.VITE_FIREBASE_APP_ID,
    }
  }
  // Read sibling snag-app/.env automatically for zero-friction local pilot setup
  const envPath = path.resolve(process.cwd(), "../snag-app/.env")
  if (!fs.existsSync(envPath)) return null
  const raw = fs.readFileSync(envPath, "utf8")
  const vars = {}
  for (const line of raw.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (m) vars[m[1]] = m[2].trim().replace(/^["']|["']$/g, "")
  }
  if (!vars.VITE_FIREBASE_API_KEY || !vars.VITE_FIREBASE_PROJECT_ID) return null
  return {
    apiKey: vars.VITE_FIREBASE_API_KEY,
    authDomain: vars.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: vars.VITE_FIREBASE_PROJECT_ID,
    storageBucket: vars.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: vars.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: vars.VITE_FIREBASE_APP_ID,
  }
}

function wrapDocRef(clientDb, rawRef) {
  return {
    _raw: rawRef,
    id: rawRef.id,
    async get() {
      const s = await cGetDoc(rawRef)
      return {
        id: s.id,
        ref: this,
        exists: s.exists(),
        data: () => s.data(),
      }
    },
    set(data, opts) {
      return cSetDoc(rawRef, stripUndefined(data), opts)
    },
    update(data) {
      return cUpdateDoc(rawRef, stripUndefined(data))
    },
    onSnapshot(cb, errCb) {
      return cOnSnapshot(
        rawRef,
        (s) =>
          cb({
            id: s.id,
            ref: this,
            exists: s.exists(),
            data: () => s.data(),
          }),
        errCb
      )
    },
  }
}

function wrapQuerySnap(clientDb, snap) {
  const docs = snap.docs.map((d) => ({
    id: d.id,
    ref: wrapDocRef(clientDb, d.ref),
    exists: true,
    data: () => d.data(),
  }))
  return {
    docs,
    empty: snap.empty,
    size: snap.size,
    docChanges() {
      return snap.docChanges().map((c) => ({
        type: c.type,
        doc: {
          id: c.doc.id,
          ref: wrapDocRef(clientDb, c.doc.ref),
          exists: true,
          data: () => c.doc.data(),
        },
      }))
    },
  }
}

function createClientAdapter(clientDb) {
  const makeQueryWrapper = (colName, constraints = []) => {
    const colRef = cCollection(clientDb, colName)
    const buildQ = () => (constraints.length ? cQuery(colRef, ...constraints) : colRef)
    return {
      doc(id) {
        return wrapDocRef(clientDb, id ? cDoc(clientDb, colName, id) : cDoc(colRef))
      },
      async add(data) {
        const ref = await cAddDoc(colRef, stripUndefined(data))
        return wrapDocRef(clientDb, ref)
      },
      where(field, op, value) {
        return makeQueryWrapper(colName, [...constraints, cWhere(field, op, value)])
      },
      async get() {
        const snap = await cGetDocs(buildQ())
        return wrapQuerySnap(clientDb, snap)
      },
      onSnapshot(cb, errCb) {
        return cOnSnapshot(buildQ(), (snap) => cb(wrapQuerySnap(clientDb, snap)), errCb)
      },
    }
  }

  return {
    collection: (name) => makeQueryWrapper(name, []),
    batch() {
      const b = cWriteBatch(clientDb)
      return {
        set: (docRef, data, opts) => b.set(docRef._raw || docRef, stripUndefined(data), opts),
        update: (docRef, data) => b.update(docRef._raw || docRef, stripUndefined(data)),
        commit: () => b.commit(),
      }
    },
  }
}

export function initFirebase() {
  if (dbInstance) return { db: dbInstance, mode: activeMode }

  const inlineJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
  const credPath = process.env.GOOGLE_APPLICATION_CREDENTIALS
  const projectId = process.env.FIREBASE_PROJECT_ID || "snag-app-firebase"

  // Mode 1: Preferred Production Firebase Admin SDK (if service account key provided)
  if (inlineJson && inlineJson.trim().startsWith("{")) {
    if (!admin.apps.length) {
      const serviceAccount = JSON.parse(inlineJson)
      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
        projectId: serviceAccount.project_id || projectId,
      })
    }
    dbInstance = admin.firestore()
    dbInstance.settings({ ignoreUndefinedProperties: true })
    activeMode = "admin"
    console.log("[firebase] Connected via Firebase Admin SDK (env JSON)")
    return { db: dbInstance, mode: activeMode }
  }

  if (credPath && fs.existsSync(path.resolve(credPath))) {
    if (!admin.apps.length) {
      const serviceAccount = JSON.parse(fs.readFileSync(path.resolve(credPath), "utf8"))
      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
        projectId: serviceAccount.project_id || projectId,
      })
    }
    dbInstance = admin.firestore()
    dbInstance.settings({ ignoreUndefinedProperties: true })
    activeMode = "admin"
    console.log("[firebase] Connected via Firebase Admin SDK (serviceAccountKey.json)")
    return { db: dbInstance, mode: activeMode }
  }

  // Mode 2: Zero-friction fallback using official Firebase Web SDK (snag-app/.env)
  const webCfg = loadWebFirebaseConfig()
  if (webCfg) {
    const app = getClientApps().length ? getClientApps()[0] : initClientApp(webCfg)
    const clientDb = getClientFirestore(app)
    dbInstance = createClientAdapter(clientDb)
    activeMode = "client"
    console.log(`[firebase] Connected via Firebase Web SDK (project: ${webCfg.projectId}) — drop serviceAccountKey.json anytime to upgrade to Admin SDK`)
    return { db: dbInstance, mode: activeMode }
  }

  throw new Error(
    "Missing Firebase configuration. Place serviceAccountKey.json in whatsapp-bot/ OR ensure ../snag-app/.env exists."
  )
}

export const FieldValue = {
  serverTimestamp: () => (activeMode === "admin" ? admin.firestore.FieldValue.serverTimestamp() : cServerTimestamp()),
  increment: (n) => (activeMode === "admin" ? admin.firestore.FieldValue.increment(n) : cIncrement(n)),
  arrayUnion: (...items) => (activeMode === "admin" ? admin.firestore.FieldValue.arrayUnion(...items) : cArrayUnion(...items)),
}

export const Timestamp = admin.firestore.Timestamp
