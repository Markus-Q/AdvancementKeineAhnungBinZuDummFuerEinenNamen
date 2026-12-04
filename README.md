# Real Life Advancements

Minecraft-artige Advancements fürs echte Leben. Stichwort eintippen, Gemini erzeugt Titel, Beschreibung und Icon.

Alles läuft kostenlos (Firebase Spark, Cloudflare Free, Gemini-Free-Key).

## So ist es geschützt
- Der Gemini-Key liegt nur als Secret im Cloudflare Worker, nie im Repo.
- Der Worker prüft bei jeder Anfrage dein Google-Login-Token. Nur `zerenmax@gmail.com` (verifiziert) kommt durch, nur von `https://markus-q.github.io` aus.
- Die Firestore-Regeln lassen ebenfalls nur diese E-Mail lesen und schreiben.

## Einrichtung (einmalig)

**1. Firebase (kostenlos, Spark-Plan, keine Karte)**
1. https://console.firebase.google.com -> Projekt anlegen (Google Analytics aus).
2. Build -> Authentication -> Get started -> Sign-in method -> Google aktivieren.
3. Authentication -> Settings -> Authorized domains -> `markus-q.github.io` hinzufügen.
4. Build -> Firestore Database -> Create database (Production mode, Standort egal).
5. Firestore -> Rules: Inhalt von `firestore.rules` einfügen -> Publish.
6. Project settings -> Your apps -> Web (`</>`) -> App registrieren -> `firebaseConfig` in `firebase-config.js` eintragen.

**2. Gemini-Key (kostenlos)**
https://aistudio.google.com/apikey -> Create API key.

**3. Cloudflare Worker (kostenlos)**
1. https://dash.cloudflare.com -> Workers & Pages -> Create -> Create Worker (Name z. B. `advancements-api`) -> Deploy.
2. Edit code -> alles durch den Inhalt von `worker/worker.js` ersetzen -> Deploy.
3. Settings -> Variables and Secrets:
   - `GEMINI_API_KEY` (Typ Secret) = dein Key
   - `FIREBASE_PROJECT_ID` (Text) = Project ID aus Firebase
   - `ALLOWED_EMAIL` (Text) = zerenmax@gmail.com,scherber.philipp1@gmail.com
   - `ALLOWED_ORIGIN` (Text) = https://markus-q.github.io
4. Settings -> Bindings -> Add -> Workers AI -> Variable name `AI` -> Deploy (kostenlose Bilderzeugung).
5. Worker-URL (`https://advancements-api.<name>.workers.dev`) in `firebase-config.js` bei `WORKER_URL` eintragen.

**4. GitHub Pages**
Repo -> Settings -> Pages -> Branch `main`, Ordner `/ (root)`. Seite: https://markus-q.github.io/AdvancementKeineAhnungBinZuDummFuerEinenNamen/

Der Worker fragt bei Google ab, welche Gemini-Modelle dein Key hat, und nimmt das neueste.
Funktionen: Suche, Filter, Sortierung, Bearbeiten, Neu würfeln (Bild/Text), XP (von der KI vergeben, 10 bis 200) und Level.

KI-Aktivität: Beim Erzeugen zeigt die Seite live, was Text-KI und Bild-KI tun (Modell, Anweisung, Dauer, Ergebnis). Die KIs bekommen die App-Idee, Beispiele und die letzten Einträge als Kontext.

Bilder: erst Cloudflare Workers AI (FLUX, kostenlos), dann Gemini, sonst Eintrag ohne Bild. Bei Gratis-Gemini-Keys sind Bildmodelle meist gesperrt (429).
