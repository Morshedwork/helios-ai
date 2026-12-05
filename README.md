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

Choose **Launch Autonomous Mission** on Home or open `/#live` for the interactive Setagaya field site. Select a mapped roof, inspect its surveyed panel layout, and activate the proposal to start Energy Fabric. Bring in a cloud front to recalculate dispatch. Applying the 7 kW feeder limit starts the factory, where each worker exposes its actual inputs, policy diff, pytest results and dispatch replay. **Run automatically** advances these same operations. Refreshing the tab reconnects to its run. Investment, grid operations and GPU work are simulated.

**Play 2-minute mission** on Home opens the guided orbital flight and screening scenario. Its clock waits for live calculations and tests. Run `npm run test:ui -- --hackathon-only` to verify that presentation.

Open **Dashboard** to see the Setagaya solar estimate, the hourly generation profile, and the latest agent activity. **3D Models** opens the Setagaya house, the neighborhood survey, or the conceptual spacecraft. **Try free demo** opens an isolated workspace with the 3D views, Energy Fabric, and Agent Factory. It uses local deterministic planning and bundled public data, with no account, billing, or API key required.

Use **Sign in** or **Create an account** to save work in a separate password-protected workspace. Local accounts and demo sessions are stored on the running Helios server. Demo cookies last 24 hours, and account sign-ins last seven days. The original localhost workspace is available when signed out. On hosted instances, `HELIOS_REQUIRE_SESSION=1` makes workspace tools ask visitors to start a free guest demo. Opening a demo from a tool page keeps that page open.

1. **Home.** Select **Play guided flight** to fly from the satellite through the neighborhood, rooftop, battery bank, GPU hall, and district network. Pause at any point, scroll to take over, or jump to a chapter. The readings come from the selected site and its active simulation. Select **Explore in 3D** for the detailed rooftop calculation.
2. **Energy Atlas.** Open the Tokyo map to zoom from Earth to the Setagaya house, inspect its aerial imagery, and play or scrub the hourly solar estimates beside the map. **3D house** shows the LiDAR-fitted roof, surrounding building envelopes, and proposed panel layout. Toggle the laser returns and panels to inspect the geometry. **Open in Google Earth** opens the same coordinates in Google’s viewer. Run a site mission to follow dispatch planning and verification on the map. [OpenStreetMap house outline](https://www.openstreetmap.org/way/1541021202)
3. **Energy Fabric.** Inspect a simulated neighborhood of 20 rooftops, three shared batteries and one data center. Compare baseline and optimized schedules. Change weather, GPU capacity, deadlines, feeder limits, prices, and household load to recalculate hourly energy flows. Use the separate single-rooftop scenario for the 20 kWh benchmark.
4. **Agent Factory.** Start a site mission from the Atlas or Tokyo map and follow the recorded handoffs from rooftop assessment through compute planning and policy verification. Select a stage to inspect its evidence and use **Follow run** to return to the live stage. If the run includes Blender, it uses modeled roof pitch and obstacles to calculate shade-adjusted generation for both roof faces. The Compute Agent compares solar scenarios against the same workload and feeder limits. **Inject software fault** and **Verify & repair** exercise policy recovery in the repair panel.

Home, Atlas, the Earth map, Fabric, the factory, spacecraft inspection and the guided descent are also available at `/#home`, `/#atlas`, `/#map`, `/#fabric`, `/#factory`, `/#spacecraft` and `/#assessment`.

## Resources and assumptions

The map opens over the Setagaya house on aerial imagery from the Geospatial Information Authority of Japan. An attributed local aerial mosaic preserves the house view offline. The layer picker also includes NASA Blue Marble, dated NASA / NOAA VIIRS observations, the 2016 EOX Sentinel-2 mosaic, and OpenStreetMap streets. [GSI tile catalog](https://maps.gsi.go.jp/development/index.html) · [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/) · [EOxCloudless](https://cloudless.eox.at/) · [OpenStreetMap](https://www.openstreetmap.org/copyright)

The Setagaya demo follows one house from aerial selection to energy yield. Select **Inspect mapped outline**, then **Open 3D roof**. The server tests whether the selected coordinate is inside the mapped footprint. The outline covers 69.03 m² and overlaps the corresponding PLATEAU building footprint by 99.25% using intersection over union. [OpenStreetMap building](https://www.openstreetmap.org/way/1541021202) · [Setagaya 2025 city model](https://www.geospatial.jp/ckan/dataset/plateau-13112-setagaya-ku-2025)

The 3D roof uses a four-plane reconstruction from Tokyo’s airborne laser survey. Of 2,248 roof returns, 450 were withheld from the fit. The 95th-percentile vertical difference on that held-out set is 0.033 m. The derived roof surface is 74.063 m². Its proposed array fits 13 panels of 2 × 1 m, with 25 cm edge clearance and 4 cm spacing. At 400 W each, those modules total 5.2 kWp. The 40 nearby buildings use PLATEAU envelopes. [Tokyo airborne laser survey](https://www.geospatial.jp/ckan/dataset/tokyopc-23ku-2024)

The **3D house** view opens at the entry. Select **Roof** for the array and **Neighborhood** for the building within the mapped block. The two-storey facade, window positions, slate, rainwater fittings and entrance court are illustrative. Switch off **Modeled finishes** and turn on **LiDAR points** to compare the survey geometry with the samples. The solar calculation uses the fitted roof planes.

**Neighborhood** opens a 192 × 172 m survey of Setagaya at `/#map?view=neighborhood`. Select a building on the map or in the inspector, then choose **Frame building** for a closer view. **Whole block** returns to the overview. The daylight slider uses local solar time. Each entry identifies its roof as a LiDAR reconstruction or a PLATEAU envelope. The road outlines come from PLATEAU transportation polygons, with GSI imagery projected onto the terrain. Tree crowns are modeled from vegetation patches in the imagery and available elevation measurements. The regional energy simulation continues to use its own rooftop and workload scenario.

The final block contains 136 selectable buildings. Sixty-seven have LiDAR roof surfaces with an hourly, area-weighted estimate of unshaded incident sunlight. The 69 remaining entries use city-model envelopes. Toggle **Labels** to show arrows anchored to visible buildings, streets and trees. **Run and watch agents** starts a Setagaya House mission and opens Agent Factory. Its 3D view follows rooftop assessment, dispatch and verification, and each recorded result is tied to the site and run ID. An open Factory tab also detects missions started from another tab.

At the end of a guided run, Agent Factory opens the **Mission report** for that run. It records the roof assessment, modeled solar yield, neighborhood dispatch and GPU workload, plus the policy tests, repairs and release decision. **Mission reports** in the Factory reopens saved results in the current workspace.

The neighborhood demo preselects **Demonstrate a policy repair**. This stages a candidate that counts battery charging energy twice. QA executes the independent checks and blocks that candidate. The repair agent corrects the energy accounting, repeats the checks, and deploys the candidate only if the energy and grid checks pass. Clear the option to verify the current candidate. The general Factory launch leaves the option off by default.

The Setagaya report includes a 20-year household investment projection in Japanese yen. Year one uses the roof's annual planning yield. The saved site dispatch supplies the estimated shares used directly and exported. The cash-flow table includes installation, operating costs, changes in the export tariff and annual degradation. Adjust the assumptions to compare payback, project ROI and net present value with the saved case. The report lists its rate sources, exclusions and discount rate. [Japan METI residential solar assumptions](https://www.meti.go.jp/shingikai/santeii/pdf/114_02_00.pdf#page=34) · [FY2026 feed-in tariffs](https://www.meti.go.jp/press/2025/03/20260319004/20260319004.html) · [TEPCO post-FIT rate](https://www.tepco.co.jp/ep/renewable_energy/plan/standard.html)

For June 15, 2024, the proposed array yields an estimated 24.76 kWh before nearby shade. This uses NASA POWER’s hourly direct and diffuse irradiance, the fitted panel directions, and a 0.80 performance ratio. A Blender ray trace using 40 surrounding building envelopes gives 24.73 kWh after building shade for that day. The annual estimate uses a separate Tokyo specific-yield assumption. [NASA POWER hourly data](https://power.larc.nasa.gov/docs/services/api/temporal/hourly/)

The runtime includes the prepared survey asset. To reproduce the geometry, run `scripts/prepare-setagaya.py` with the CityGML tile and Tokyo laser tile linked in `frontend/public/assets/ATTRIBUTION.txt` and the script. The preparation environment requires NumPy, Shapely, pyproj and laspy.

At neighborhood zoom, select **Public map features** to load buildings, roads, railways and waterways for the visible area. Pan to another area and select it again to load that view. The overlay uses worldwide OpenStreetMap data from OpenFreeMap, with detail that varies by location. Rooftop analysis uses the bundled Manila and Tokyo survey footprints. [OpenFreeMap](https://openfreemap.org/)

The application includes original NASA POWER hourly responses from June 15, 2024 for both sites. Each observation includes its source, local solar time reference, parameter units, measurement date, coordinates and retrieval timestamp. Selecting a different historical date requests NASA POWER and caches a validated response. The UI identifies synthetic fallback data whenever the service cannot supply complete observations. [NASA POWER hourly data](https://power.larc.nasa.gov/docs/services/api/temporal/hourly/)

The fallback model for sites without survey data assumes 75% usable area, 2 m² per 400 Wp panel and a performance ratio of 0.80. For an hourly interval it multiplies regional insolation by installed capacity and the performance ratio, using a 1 kW/m² reference irradiance. Annual estimates use 1,450 kWh/kWp in Manila and 1,150 kWh/kWp in Tokyo. Storage, energy dispatch, regional procurement and GPU activity are simulated.

The orbital flight blends the halftone Earth into the NASA Blue Marble surface as it approaches the selected region. In the rooftop assessment and Energy Fabric, each hour uses the site coordinates and observation date to set the Sun's direction and the shadows cast by roofs, modules and equipment.

The optional Blender assessment traces direct-beam shading at nine locations per fitted panel over 24 hourly intervals. Toggle the neighboring building envelopes to compare their impact. For sites with a hypothetical gable, select a pitch and azimuth. Set `HELIOS_BLENDER_EXE` to the local Blender executable if automatic detection does not find it.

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

Run `npm.cmd run test:ui -- --portal-only` to check free demo isolation, account creation, sign-out, and sign-in in a disposable workspace.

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
