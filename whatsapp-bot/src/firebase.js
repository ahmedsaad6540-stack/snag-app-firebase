import admin from "firebase-admin"
import fs from "node:fs"
import path from "node:path"

let dbInstance = null

export function initFirebase() {
  if (dbInstance) return { db: dbInstance, admin }

  const inlineJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
  const credPath = process.env.GOOGLE_APPLICATION_CREDENTIALS
  const projectId = process.env.FIREBASE_PROJECT_ID || "snag-app-firebase"

  if (!admin.apps.length) {
    if (inlineJson && inlineJson.trim().startsWith("{")) {
      const serviceAccount = JSON.parse(inlineJson)
      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
        projectId: serviceAccount.project_id || projectId,
      })
    } else if (credPath && fs.existsSync(path.resolve(credPath))) {
      const serviceAccount = JSON.parse(fs.readFileSync(path.resolve(credPath), "utf8"))
      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
        projectId: serviceAccount.project_id || projectId,
      })
    } else {
      throw new Error(
        "Missing Firebase credentials. Set GOOGLE_APPLICATION_CREDENTIALS (path to serviceAccountKey.json) or FIREBASE_SERVICE_ACCOUNT_JSON in .env"
      )
    }
  }

  dbInstance = admin.firestore()
  dbInstance.settings({ ignoreUndefinedProperties: true })
  return { db: dbInstance, admin }
}

export const FieldValue = admin.firestore.FieldValue
export const Timestamp = admin.firestore.Timestamp
