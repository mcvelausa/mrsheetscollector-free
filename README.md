# MrSheetsCollector

MrSheetsCollector is a web app for building and maintaining product collections in Google Sheets. It can read product details from photos or text with AI, scan barcodes, search for product images, and save collection data to Google Drive and Sheets. The interface supports Spanish and English.

## Requirements

- Node.js 22 or later
- npm
- Docker Engine and Docker Compose v2 when using the container setup
- Google authentication and API configuration for Drive and Sheets features
- An API key for the selected hosted AI provider, when using that provider
- Ollama installed locally, or the supplied Docker Compose service, when using the Gemma provider
- Internet access to install dependencies, download the optional image model, and use hosted AI or online barcode lookups

## Setup

1. Install dependencies:

   ```sh
   npm install
   ```

2. Copy `.env.example` to `.env` and set the values needed by your deployment. `AI_PROVIDER` selects the default provider (`google`, `claude`, or `gemma`); `AI_PROVIDER_ASK` controls whether the app prompts users to select one. `AI_LOCAL_ONLY=true` sends every AI call to the local model (Gemma on Ollama, or the llama.cpp server in `LOCAL_AI_URL`) and hides the cloud providers. Google and Anthropic keys are only needed for their corresponding providers. Gemma runs through Ollama; configure `OLLAMA_BASE_URL` and `GEMMA_MODEL` if the defaults do not match your local setup. Set `LOCAL_AI_URL` (and optionally `LOCAL_AI_MODEL`) to use an OpenAI-compatible llama.cpp server instead of Ollama. The local provider never searches the web.

3. Set your Google OAuth and (optionally) Firebase web app variables in `.env` (`GOOGLE_OAUTH_CLIENT_ID`, `FIREBASE_PROJECT_ID`, `FIREBASE_APP_ID`, `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_STORAGE_BUCKET`, `FIREBASE_MESSAGING_SENDER_ID`). None of these values are stored in repository files or baked into client builds; the server provides them dynamically at runtime. In Firebase Authentication (when using Firebase sign-in), enable Google sign-in and add the app host to the authorized domains. In Google Cloud, enable the Drive and Sheets APIs, configure the OAuth consent screen and authorized origins for the app URL, and **restrict the browser Firebase `apiKey`** in *APIs & Services → Credentials* to your app's HTTP referrers and to Firebase Auth APIs (*Identity Toolkit API* / *Token Service API*). The app requests access to Sheets, files it creates, and Drive file metadata.

4. Start the development server:

   ```sh
   npm run dev
   ```

   The app is served on port `3000` by default. Set `PORT` to use another port. The `predev` and `prebuild` scripts copy the browser OCR and ONNX runtime assets from installed packages into `public/`; a separate OCR language-data download is not needed.

5. (Optional) Download the local image classifier used to recognize product type and color without a hosted AI call:

   ```sh
   npm run models
   ```

   This downloads about 420 MB into the ignored `models/` directory. The server loads this model from disk and does not fetch it at runtime. Text recognition uses PaddleOCR on the server and can fall back to the bundled Tesseract.js files in the browser.

## Google Drive folder and Sheets format

The app keeps everything in one working folder in your Google Drive. On the first sign-in it creates a folder named **`MrSheetsCollector`** at the root of *My Drive*; you do not need to create anything by hand. To use a different folder, open **Administración → Otra carpeta / nueva carpeta…** and create it from the app: with the `drive.file` permission the app can only add files to folders it created itself.

Each collection is a separate Google Sheet named `<Collection>-MrSheetsCollector` (the suffix is hidden in the app). Product photos go into a `Fotos` subfolder, with a timestamp prefixed to the original file name. For example:

```text
My Drive/
└── MrSheetsCollector/
    ├── Cómics-MrSheetsCollector         (Google Sheet, tab "Cómics")
    ├── Juguetes-MrSheetsCollector       (Google Sheet, tab "Juguetes")
    ├── Copia_2026-12-20                 (optional backup, ignored when searching)
    └── Fotos/
        ├── 1797380612618_IMG_0001.jpg
        └── 1797380614379_IMG_0002.jpg
```

Row 1 of each tab holds the headers: `Fecha Registro`, then one column per field of the collection, then `Foto URL` and `Vista Previa`. Each following row is one product. Example for the built-in *Cómics* collection:

| Fecha Registro | Título | Número | Editorial | Año | Guion / Dibujo | Estado | Cantidad | Precio | Moneda | Notas | Foto URL | Vista Previa |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-20 18:30 | Spider-Man | #12 | Marvel | 1994 | Todd McFarlane | Muy bueno | 1 | 19.95 | Euros | Portada variante | https://drive.google.com/file/d/FILE_ID/view | `=IMAGE("https://lh3.googleusercontent.com/d/FILE_ID")` |

- **Fecha Registro** is the date and time the product was added (`YYYY-MM-DD HH:MM`).
- The field columns come from the collection definition. You can add, rename or remove fields, and create new collections, in the app. Headers are written in the interface language (Spanish or English).
- **Foto URL** is the link to the photo in `Fotos/`, and **Vista Previa** shows it as a thumbnail with the `=IMAGE()` formula. Both can be empty.
- Files whose name starts with `Copia_` are treated as backups and are skipped when checking whether you already own a product.

You do not have to move an existing spreadsheet into the folder. Use **Importar desde un Google Sheet a tu colección**, paste the sheet's URL or ID and choose which tabs to import. Row 1 must contain the headers, and every row needs a title. Columns are matched loosely by name: `Título`/`Title`/`Nombre`/`Producto`, `Cantidad`/`Stock`/`Qty`, `Fecha`/`Date`, `Foto URL`/`Link`, and so on. Accents and capital letters are ignored.

## Run with Docker

The web client, server, OCR, barcode reader and local photo-recognition model are built into one image. Configure `.env` first, then:

```sh
docker compose up --build -d
```

Open [http://localhost:3000](http://localhost:3000). By default the app connects to a llama.cpp server on the host at `http://host.docker.internal:18881`. Set `DOCKER_LOCAL_AI_URL` to use another OpenAI-compatible endpoint. To use Ollama already running on the host, add these values to `.env`:

```env
DOCKER_LOCAL_AI_URL=
DOCKER_OLLAMA_URL=http://host.docker.internal:11434
```

`AI_LOCAL_ONLY` defaults to `true`, so hosted providers are not called. If `models/` exists it is copied into the image; otherwise the build downloads the model (about 420 MB). The photo classifier selects the large model with at least 3 GB available, the smaller model between 1 and 3 GB, and disables object classification below 1 GB. Allocate around 4 GB of memory to Docker for the large model. Set `VISION_MODEL=off` in `.env` to disable object classification explicitly; text hints, barcode-based identification, and color detection remain available.

To run Ollama in a container instead, set `DOCKER_LOCAL_AI_URL=` and `DOCKER_OLLAMA_URL=http://ollama:11434` in `.env`, then start the Ollama profile and download Gemma once:

```sh
docker compose --profile ollama up --build -d
docker compose exec ollama ollama pull gemma4:e4b
```

Stop the containers with `docker compose down`. The optional Ollama container stores its models in a named volume.

## Troubleshooting

- **The app opens but local AI is unavailable:** `AI_LOCAL_ONLY=true` prevents cloud calls but does not start a local model server. Make sure llama.cpp/Open WebUI is listening on port `18881`, or set `DOCKER_LOCAL_AI_URL=` and `DOCKER_OLLAMA_URL=http://host.docker.internal:11434` for host Ollama. Confirm the configured model is downloaded (`ollama list`; `ollama pull gemma4:e4b` if needed).
- **Using Ollama in Compose:** check its logs with `docker compose --profile ollama logs -f ollama`, then pull the configured Gemma model with the command above.
- **Photo object recognition is disabled or runs out of memory:** check the container memory limit and `VISION_MODEL` setting. The classifier turns off automatically below 1 GB; color detection, barcode identification, and text hints still work.
- **The container is not responding:** inspect `docker compose logs -f app` and check `http://localhost:3000/api/health`. The health route returns `{"ok":true}` when the server is ready.
- **Google sign-in is rejected:** add the deployed hostname to Firebase Authentication's authorized domains and make sure the Google OAuth origins include the app URL.

## Deploy to Render

The repository includes a Render Blueprint in `render.yaml`. In Render, choose **New → Blueprint** and select this repository. The Blueprint builds the Docker image and uses a 4 GB plan because the local photo-recognition model needs substantial memory. Render cannot connect to Ollama or llama.cpp running on your computer, so this configuration uses Gemini; add `GEMINI_API_KEY` and your `GOOGLE_OAUTH_CLIENT_ID` / `FIREBASE_*` variables in the Render dashboard. Add the deployed host to Firebase Authentication's authorized domains and configure the Google OAuth origins for that URL. Set the `VITE_PUBLIC_APP_URL` environment variable to the deployed URL so the "Install on iPhone" QR code points to it (it is passed to the Docker build). The `pro` plan is a paid Render plan.

## Install on a phone and use offline

On iPhone, open the deployed app in Safari, tap **Share**, then **Add to Home Screen**. The app shell and browser OCR assets are cached for offline use. Sign in with Google while online first; after that, previously loaded Sheets data can be read from the local cache. Creating or updating Sheets, Google sign-in, hosted AI, and online barcode lookups still need an internet connection. Barcode scanning and browser OCR use bundled local assets; `AI_LOCAL_ONLY=true` keeps AI requests on the configured local model.

## Common commands

```sh
npm run dev              # Start the app in development mode
npm run build            # Build the client for production (required before npm start)
npm run build:server     # Bundle the Express server into server.mjs
npm start                # Start the production server
npm run preview          # Preview the Vite production build
npm run lint             # Run TypeScript checks
npm test                 # Run all unit and React component tests
npm run test:unit        # Run server, AI and security unit tests only (Vitest, Node environment)
npm run test:react       # Run React component tests once (Vitest + Testing Library)
npm run test:react:watch # Run React component tests in interactive watch mode
npm run test:coverage    # Run both suites with coverage and check the 80% per-file minimum
npm run sonar            # Run coverage and analyze it in a local SonarQube (needs SONAR_TOKEN)
npm run models           # Download the optional local image classifier
```

## Project layout

- `src/App.tsx` — main application and collection workflow
- `src/components/` — user interface components
- `src/lib/` — authentication, Google Workspace access, localization, offline storage, OCR, and image helpers
- `ai/` — AI provider, barcode, and OCR server-side logic
- `shared/` — shared barcode parsing helpers
- `scripts/` — model download and browser OCR asset setup
- `server.ts` — Express API and Vite development server
- `public/` — PWA manifest, service worker, and app icons
- `Dockerfile`, `compose.yaml`, `render.yaml` — container build and deployment configuration
- `vitest.config.ts` — Vitest + `jsdom` configuration for React component tests
- `vitest.unit.config.ts` — Vitest configuration for the unit tests (Node environment)
- `tests/*.test.ts`, `tests/unit/` — unit and security tests, including the Express routes
- `tests/react/` — React Testing Library component test suites and `jsdom` setup
- `sonar-project.properties` — SonarQube analysis settings
- `.github/` — GitHub Actions workflows and Dependabot configuration
- `SECURITY.md` — how to report a security problem and the owner's checklist

## Testing

The test suite is split into two layers that run offline without Google credentials, external AI services, or the optional image model:

- **Unit and security tests (`npm run test:unit`):** executed with Vitest in a Node environment (`tests/*.test.ts` and `tests/unit/*.test.ts`). They cover the Express API routes, image color detection, text/barcode-based object identification, printed barcode parsing and check digits, Google Drive/Sheets URL and row helpers, offline state helpers, localization completeness and interpolation placeholders, server message language isolation, AI provider routing/error mapping, and security controls (OAuth audience/scope checks, SSRF/private-IP filtering, spreadsheet formula-injection sanitization, streaming body limits, and prototype-pollution guards).
- **React component tests (`npm run test:react` or `npm run test:react:watch`):** executed with Vitest, `jsdom`, React Testing Library, and `@testing-library/jest-dom` (`tests/react/`). They cover the main app flows, the browser-side helpers in `src/lib/`, Google sign-in states and i18n rendering (`SignedOutScreen`), offline/sync status banners (`OfflineBanner`), Drive/Sheets sync and picker modals (`ConfirmSyncModal`, `FolderPickerModal`, `AddToSheetModal`), AI provider selection and field suggestions (`AiProviderSelect`, `AiProviderPicker`, `AiSuggestButton`), keyboard/row navigation and image lightbox (`RowNavArrows`, `ImageLightbox`), quick cell editing and dirty-state guards (`MatchQuickEdit`), and search-term highlighting (`highlight`).

Run both suites together with `npm test`.

### Coverage and Sonar

`npm run test:coverage` runs both suites and fails if any measured file is below 80% in statements, branches, functions or lines. LCOV reports are written to `coverage/unit/lcov.info` and `coverage/react/lcov.info`; generated coverage directories are ignored by Git.

To analyze the project in a local SonarQube, start the server, create a token in it and run:

```sh
SONAR_TOKEN=your-token npm run sonar
```

The scan uses `http://localhost:9000` unless `SONAR_HOST_URL` is set.

### Continuous integration

GitHub Actions runs these workflows on pull requests and on every push to `main`:

- **SonarQube & Coverage** (`sonar.yml`): type check, build, and both test suites with coverage. The Sonar analysis is optional: it is skipped, and the check still passes, unless the `SONAR_TOKEN` repository secret is configured (with `SONAR_HOST_URL` for your own server, which must be reachable from GitHub).
- **Security** (`security.yml`): `npm audit` of production dependencies (high or critical fails) and a Semgrep code scan. It also runs every Monday.

Dependabot opens pull requests for npm updates weekly, and for GitHub Actions and Docker updates monthly.

## Configuration and data

See [SECURITY.md](SECURITY.md) for how the app is protected, how to report a problem, and the checklist for a public deployment.

Do not commit private API keys or OAuth client secrets. Keep deployment credentials in environment-specific secret storage. When deploying publicly with server-side AI keys (`GEMINI_API_KEY` or `ANTHROPIC_API_KEY`), protected `/api/*` routes require a valid Google sign-in token (`API_REQUIRE_AUTH=true`), and you can restrict access to specific accounts via `ALLOWED_EMAILS` (comma-separated). Collection data is stored in the Google Sheets and Drive account connected by the user; uploaded Drive photos allow link viewing by default so Google Sheets `=IMAGE()` thumbnails render, which can be switched off in **Settings** to keep new photos private. Browser-side preferences and offline data use local storage and IndexedDB and are cleared on sign-out.

## License

Released under the [MIT License](LICENSE).
