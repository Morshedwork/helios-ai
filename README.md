# HELIOS

HELIOS is a local autonomous energy operating system for exploring solar resources, coordinating neighborhood electricity and GPU workloads, and testing dispatch policies before deployment. Its animated front page leads into three connected workspaces.

## Run locally

The tested environment uses Python 3.12 and Node.js 22. On Windows, open PowerShell in the project directory and run the launcher.

```powershell
.\Start-Helios.ps1
```

The launcher installs missing project dependencies, builds the client, and starts the service. Open [the local application](http://127.0.0.1:8787/). Use the launcher’s `-Python` argument to supply a Python executable, or `-Port` to select a different local port.

The equivalent commands on macOS or Linux follow the same build sequence.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
npm ci
npm run build
.venv/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8787
```

For frontend development, run the API on port 8787 and use `npm run dev` in a second terminal. Vite proxies API traffic to the local Python service.

## Explore the system

1. **Home.** Scroll to fly from the articulated satellite to the selected region, neighborhood, roof, battery bank, GPU hall and district network. Scroll upward to retrace the camera path, or use the chapter controls to jump to a stop. The readings come from the selected site and its active simulation. Select **Explore in 3D** for the detailed rooftop calculation.
2. **Energy Atlas.** Open the Tokyo map to inspect the Setagaya house on Japanese aerial imagery and see its mapped OpenStreetMap outline. Open the solar calculation to compare hourly estimates and change the observation date. The 3D roof and proposed panel layout are modeled. [OpenStreetMap house outline](https://www.openstreetmap.org/way/1541021202)
3. **Energy Fabric.** Inspect a simulated neighborhood of 20 rooftops, three shared batteries and one data center. Compare baseline and optimized schedules. Change weather, GPU capacity, deadlines, feeder limits, prices, and household load to recalculate hourly energy flows. Use the separate single-rooftop scenario for the 20 kWh benchmark.
4. **Agent Factory.** Zoom to a mapped rooftop in Factory, or start its mission from the Atlas. Factory follows the run from map and solar evidence to GPU scheduling, feeder checks, and simulated policy release. The Compute Agent compares the site estimate with 25% less solar while holding the workload and feeder limits fixed. Open the workload queue to inspect the simulated jobs. **Inject software fault** and **Verify & repair** exercise policy recovery in the repair panel.

Home, Atlas, the Earth map, Fabric, the factory, spacecraft inspection and the guided descent are also available at `/#home`, `/#atlas`, `/#map`, `/#fabric`, `/#factory`, `/#spacecraft` and `/#assessment`.

## Resources and assumptions

The map opens over the Setagaya house on aerial imagery from the Geospatial Information Authority of Japan. An attributed local aerial mosaic preserves the house view offline. The layer picker also includes NASA Blue Marble, dated NASA / NOAA VIIRS observations, the 2016 EOX Sentinel-2 mosaic, and OpenStreetMap streets. [GSI tile catalog](https://maps.gsi.go.jp/development/index.html) · [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/) · [EOxCloudless](https://cloudless.eox.at/) · [OpenStreetMap](https://www.openstreetmap.org/copyright)

The Setagaya house has a mapped building footprint of 69.03 m². The 75% usable-area assumption fits 25 modeled 400 W panels for 10.0 kWp. The NASA POWER regional profile for June 15, 2024 yields an estimated 51.251 kWh on that date at a 0.80 performance ratio. The annual estimate uses a separate Tokyo-specific yield assumption, and the site calculation models PV output from regional observations. [NASA POWER hourly data](https://power.larc.nasa.gov/docs/services/api/temporal/hourly/)

At neighborhood zoom, select **Public map features** to load buildings, roads, railways and waterways for the visible area. Pan to another area and select it again to load that view. The overlay uses worldwide OpenStreetMap data from OpenFreeMap, with detail that varies by location. Rooftop analysis uses the bundled Manila and Tokyo survey footprints. [OpenFreeMap](https://openfreemap.org/)

The application includes original NASA POWER hourly responses from June 15, 2024 for both sites. Each observation includes its source, local solar time reference, parameter units, measurement date, coordinates and retrieval timestamp. Selecting a different historical date requests NASA POWER and caches a validated response. The UI identifies synthetic fallback data whenever the service cannot supply complete observations. [NASA POWER hourly data](https://power.larc.nasa.gov/docs/services/api/temporal/hourly/)

The base roof model assumes 75% usable area, 2 m² per 400 Wp panel and a performance ratio of 0.80. For an hourly interval, the model multiplies regional insolation in kWh/m² by installed capacity in kWp and the performance ratio, using a 1 kW/m² reference irradiance. Annual estimates use explicit specific-yield assumptions of 1,450 kWh/kWp in Manila and 1,150 kWh/kWp in Tokyo. Roof geometry, storage, physical infrastructure, regional procurement and GPU activity are simulated.

The orbital flight blends the halftone Earth into the NASA Blue Marble surface as it approaches the selected region. In the rooftop assessment and Energy Fabric, each hour uses the site coordinates and observation date to set the Sun's direction and the shadows cast by roofs, modules and equipment.

The optional Blender assessment traces direct-beam shading on the two roof faces over 24 hourly intervals. Select a pitch and azimuth, include nearby obstructions, and compare regional, unshaded, and shaded output. The extra analysis uses a local Blender installation. Set `HELIOS_BLENDER_EXE` to its executable if automatic detection does not find it. The bundled solar estimates and the interactive WebGL survey are available independently.

The separate synthetic reference day has 20 kWh of available solar. The baseline serves 8 kWh directly, exports 6 kWh and curtails 6 kWh. The optimized policy serves 12 kWh directly, charges 2 kWh, and exports 7.8 kWh across the day. Computed utilization rises from 70% to 99%, with 0.2 kWh of storage losses. Gross daily value rises from $2.14 to $3.102 before wear and operating expenses.

The finance model separates homeowner savings and rent from investor PPA and export revenue. It accounts for installation, maintenance, financing, discounting and battery replacement. Unaffordable projects, infeasible dispatch and investments below the required return can be rejected. Procurement results describe eligibility within the modeled grid and buyer constraints. All commitments are simulated.

## Execution and evidence

### Firebase map database

Set `HELIOS_FIREBASE_PROJECT_ID` in `.env` or the server environment to use Cloud Firestore as a shared cache for requested public map areas. `HELIOS_FIRESTORE_DATABASE` defaults to `(default)`. On a development machine, authenticate the Python backend with `gcloud auth application-default login`. In a deployment, attach a server identity with Firestore read and write access. The Firebase CLI has a separate sign-in. [Firestore server setup](https://firebase.google.com/docs/firestore/quickstart-server) · [Application Default Credentials](https://cloud.google.com/docs/authentication/provide-credentials-adc)

Use a dedicated Firestore database for Helios. The supplied `firestore.rules` closes direct browser and mobile access across the target database. The backend uses IAM to access its `publicMapTiles` collection, and the map reads through the Helios API. The cache fills as users request areas. A bounded SQLite cache in `HELIOS_DATA_DIR` supports local use and Firestore outages. Previously cached areas can remain available when the public tile provider is down. [Firestore rules and IAM](https://firebase.google.com/docs/firestore/security/insecure-rules)

To try Firestore locally, start the emulator with Java 21 in one PowerShell terminal. The emulator uses the checked-in rules for the default database.

```powershell
$env:npm_config_cache = Join-Path (Get-Location) '.npm-cache'
$env:FIREBASE_EMULATORS_PATH = Join-Path (Get-Location) '.runtime/firebase-emulators'
npx.cmd -y firebase-tools@latest emulators:start --only firestore --project demo-helios
```

Start Helios in a second PowerShell terminal pointed at the emulator.

```powershell
$env:HELIOS_FIREBASE_PROJECT_ID = 'demo-helios'
$env:HELIOS_FIRESTORE_DATABASE = '(default)'
$env:FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'
.\Start-Helios.ps1
```

For a self-hosted OpenMapTiles-compatible source, set `HELIOS_MAP_TILE_URL` to its `{z}/{x}/{y}` template. [Firestore emulator](https://firebase.google.com/docs/emulator-suite/connect_firestore)

### Local execution

Python performs the energy arithmetic and enforces constraints in both deterministic and model-assisted runs. The optional model planner selects from allowed engineering reviews. Choose local planning for a fully offline run. To configure optional model planning, copy `.env.example` to `.env` and fill the backend settings for your provider.

The initial fault allocates 12 kWh to export after reserving 8 kWh for the household and 4 kWh for battery charging from 20 kWh of generation. An independent pytest assertion expects 8 kWh of export. Maintenance changes an executable JSON policy flag, retains the version diff, reruns pytest in a separate process and recalculates the twin. A failed test or infeasible operating scenario holds deployment.

State, saved requirements, versioned policies, test output and JUnit reports live under `backend/runtime/`. Set `HELIOS_DATA_DIR` to run an independent workspace. Run a single application worker for the local demonstration.

```powershell
.\.venv\Scripts\python.exe -m pytest -q backend
npm.cmd run build
npm.cmd run test:ui
```

The browser test starts its own temporary service and uses an installed Chrome, Edge or Chromium executable. Set `HELIOS_BROWSER` to select one and `HELIOS_PYTHON` to specify the interpreter. The test writes evidence to `artifacts/` and keeps its scenario separate from the live workspace. Run `npm run test:ui -- --mission-only` to check the map-to-compute workflow in isolation.

Run `npm.cmd run test:ui -- --map-only` to check the Earth map and its provider fallbacks in isolation.

These commands reproduce the screen recording.

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path (Get-Location) '.runtime/browsers'
node node_modules/playwright-core/cli.js install ffmpeg
node scripts/check-browser.mjs --record
```

## Project files

| Location | Purpose |
| --- | --- |
| `frontend/src/Home.jsx`, `spacecraft.js`, `OrbitalAtlas.jsx` | Procedural spacecraft geometry, halftone rendering and 3D geographic navigation |
| `frontend/src/SolarScene.jsx`, `Assessment.jsx`, `Explorer.jsx` | Solar district, guided survey and geographical map |
| `frontend/src/Operations.jsx` | Energy Fabric, inspection, workload scheduling and Agent Factory |
| `backend/energy.py`, `network.py`, `finance.py` | Rooftop dispatch, neighborhood and GPU scheduling, and investment calculations |
| `backend/workspace.py`, `factory.py`, `planner.py` | Shared state, orchestration, verification, configuration repair and promotion |
| `backend/satellite.py`, `backend/data/observations/` | Regional data retrieval, provenance, validated cached responses and fallback |
| `backend/main.py` | Validated REST API and compiled application hosting |
| `frontend/public/assets/ATTRIBUTION.txt` | Map data and typeface attribution |

Add `--blender` to the browser recording command to include the optional ray-traced assessment.

Interactive API documentation is served at [localhost OpenAPI docs](http://127.0.0.1:8787/docs).
