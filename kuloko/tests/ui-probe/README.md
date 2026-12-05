# UI probe — citation freshness chip (WPA-3)

Headless-browser check that the Red "expired/stale" chip on chat citations
is present in the DOM **and fully visible** (inside the source drawer and
the viewport). jsdom unit tests cannot catch the failure mode this exists
for: the 2026-07-18 bug had the chip present in the DOM but clipped out of
view (a grid item's default `min-width:auto` stopped the filename from
shrinking, pushing trailing chips past the drawer edge).

Not part of the acceptance suite (needs the puppeteer docker image and a
~2 min run). Run it after any change to the source drawer, chip CSS, or
`globals.css` layout:

    cd ~/gbox2
    export SMOKE_RUN_ID=probe$$
    docker exec -i -e SMOKE_RUN_ID kuloko-api python - < tests/wp1a1_classified_setup.py
    docker exec kuloko-db psql -U kuloko_admin -d kuloko -q -c \
      "INSERT INTO group_permissions (group_id, permission_slug) SELECT id, 'query.history.view' FROM groups WHERE name='zz-smoke-cibgrp-$SMOKE_RUN_ID' ON CONFLICT DO NOTHING;"
    CADDY_IP=$(docker inspect kuloko-caddy -f '{{(index .NetworkSettings.Networks "kuloko_kuloko-proxy").IPAddress}}')
    docker run --rm --network kuloko_kuloko-proxy --add-host query.rag.local:$CADDY_IP \
      -e PROBE_USER="zz-smoke-cib-$SMOKE_RUN_ID" -e PROBE_PASS="classified-smoke-password-55" \
      -v "$PWD/tests/ui-probe:/work" -w /work --cap-add=SYS_ADMIN --init \
      ghcr.io/puppeteer/puppeteer:latest node /work/citation_chip_probe.js
    docker exec -i -e SMOKE_RUN_ID kuloko-api python - < tests/wp_teardown.py

Requires the expired fixture (Expired Procedures Notice.txt) ingested with
its 2025-01-01 governance expiry — the suite's Part 16 provisions it. The
probe exits nonzero if any chip is missing or clipped, and writes
drawer.png beside the script. The probe dir must be writable by the
container user (chmod 777 tests/ui-probe if needed; drawer.png/timeout.png
are gitignored).

# Brief probe — Amber "Unverified comparison" chip (WP-B2 follow-up)

Same idea for the research brief's comparative-guardrail chip
(`docs/Kuloko_WPB2_Comparative_Guardrail_Brief.md`): the chip must be
present, carry its text label (never colour-only), and be geometrically
unclipped in BOTH screen and print rendering. The brief is a static
self-contained HTML file, so the probe needs no login — pass the file:

    docker run --rm -e NODE_PATH=/home/pptruser/node_modules \
      -v "$PWD/tests/ui-probe:/work:ro" -v "/path/to/brief.html:/brief.html:ro" \
      -w /work --cap-add=SYS_ADMIN --init ghcr.io/puppeteer/puppeteer:latest \
      node /work/brief_chip_probe.js /brief.html

Run it after any change to `backend/kuloko_api/brief.py` rendering/CSS.
(The acceptance suite pins the chip's PRESENCE in the HTML deterministically;
this probe adds the geometry/visibility half, like the citation probe.)

# Agent Studio probe — in-app brief iframe (WP-B3)

The LOCKED no-clip nuance: the in-app brief iframe must size to content
(never clip internally) with every chip and the sources-list tail visible,
screen AND print. Needs a probe user holding `agent.run` who owns a
completed run with a (comparative) brief — create one via the API first,
then:

    CADDY_IP=$(docker inspect kuloko-caddy -f '{{(index .NetworkSettings.Networks "kuloko_kuloko-proxy").IPAddress}}')
    docker run --rm --network kuloko_kuloko-proxy --add-host query.rag.local:$CADDY_IP \
      -e NODE_PATH=/home/pptruser/node_modules \
      -e PROBE_USER="<user>" -e PROBE_PASS="<pass>" \
      -v "$PWD/tests/ui-probe:/work:ro" -w /work --cap-add=SYS_ADMIN --init \
      ghcr.io/puppeteer/puppeteer:latest node /work/agent_studio_probe.js

Run it after any change to the Agent Studio brief viewer, its iframe
sizing, or brief.py's HTML/CSS.
