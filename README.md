# Real Life Advancements

Minecraft-artige Advancements fürs echte Leben. Stichwort eintippen, Gemini erzeugt Titel, Beschreibung und Icon.

Schutz: Der Gemini-Key liegt nur als Secret in Firebase. Die Cloud Function und die Firestore-Regeln lassen ausschließlich `zerenmax@gmail.com` (verifiziert, per Google-Login) durch.

## Einrichtung (einmalig)

1. Firebase-Projekt anlegen, Blaze-Plan aktivieren und ein Budget-Limit setzen (Google Cloud Billing -> Budgets).
2. Authentication -> Sign-in method -> Google aktivieren.
3. Authentication -> Settings -> Authorized domains: `markus-q.github.io` hinzufügen.
4. Firestore Database anlegen (Standort z. B. eur3 / europe-west).
5. Project settings -> Your apps -> Web-App anlegen, die Config in `firebase-config.js` eintragen.
6. Gemini-Key aus Google AI Studio holen und in der Konsole/CLI setzen:
   ```
   npm i -g firebase-tools
   firebase login
   firebase use --add
   firebase functions:secrets:set GEMINI_API_KEY
   firebase deploy --only functions,firestore:rules
   ```
7. GitHub: Settings -> Pages -> Branch `main`, Ordner `/ (root)`.

Modellnamen stehen oben in `functions/index.js` (`TEXT_MODEL`, `IMAGE_MODEL`) und lassen sich dort anpassen.
