# Helios on Sites

The Sites publication proxies the React app and `/api` to the same HTTPS Helios service. The service runs FastAPI, Blender, and Agent Factory. It stores its workspace under `HELIOS_DATA_DIR`.

## Backend

Connect the repository to a Render Blueprint using `render.yaml`. The Blueprint defines one free Docker web service with ephemeral storage and local, deterministic planning. Test the actual Blender run against the instance limits. The free instance can sleep when idle, and restarts and deploys reset its workspace. At creation, set `HELIOS_SITE_PROXY_TOKEN` to a generated high-entropy secret in the Render dashboard.

For a backend that already has durable storage, use the same Dockerfile, mount storage at `/var/lib/helios`, and configure the environment entries from the Blueprint. A locally hosted Helios backend can retain its workspace on the machine's drive and use a tunnel to give Sites an HTTPS origin.

The service's HTTPS address is the Sites backend origin. `/api/health` is available for the host's health checks. The other API routes require the proxy's bearer token whenever it is configured.

## Sites

In the Sites source checkout, copy `worker.mjs` and `build.mjs` from this directory. Save the project's ID in `.openai/hosting.json` with the Sites project ID helper. The Worker build command is `node build.mjs` from that checkout. The site's publishing access determines who can reach Helios. Guest demos require no Helios account.

Set `HELIOS_BACKEND_ORIGIN` to the backend's HTTPS origin and `HELIOS_SITE_PROXY_TOKEN` to the matching secret in the Sites runtime settings. Publish the Worker and the matching Helios backend version together so the frontend's demo button reaches `POST /api/session/demo`.

Verify from a fresh browser session. Open an Energy Atlas or Agent Factory deep link, choose **Try free demo**, and reload the page. The browser should stay in the same isolated guest workspace. For a backend with durable storage, also confirm that the workspace survives a restart.
