# The lab's browser (moks-cms D-259, KAN-111): headless Chromium behind Playwright's run-server, one pod of the lab's
# shared emulator pool (lab-pool-browser in jithendar.com kubernetes/seo-agent-55-lab-pool.yaml). Lab runs connect with
# chromium.connect(os.environ["LAB_BROWSER_WS"]); the client (Python set `browser`, npm tool playwright-core) must be
# this version: tests/test_lab_browser.py checks every place names the same one.
#
# Microsoft's Playwright image (Apache-2.0) with the browsers for this exact version. Not browserless (SSPL).
# Built for linux/amd64 and linux/arm64 by .github/workflows/lab-browser-image.yml into
# ghcr.io/mrjithendar/lab-emulators:browser-<version>; jithendar.com pins that by digest.
FROM mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579

ENV NODE_ENV=production \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    LAB_BROWSER_PORT=3000

WORKDIR /opt/lab-browser
# playwright-core from the committed lock: npm refuses a tarball whose sha512 is not the lock's; no install scripts.
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server.js ./

# Downloads refused by Chromium's managed policy (DownloadRestrictions 3 = block all). Playwright's full Chromium is a
# Chrome for Testing build and reads /etc/opt/chrome_for_testing/policies (checked by the workflow on both CPU types);
# chrome-headless-shell, which a headless launch uses by default, reads no policy folder. So server.js is what refuses
# downloads in every context; the policy covers a client that asks for channel "chromium".
COPY policies.json /etc/opt/chrome_for_testing/policies/managed/lab.json

# The image's own non-root user (pwuser), by number so Kubernetes can check runAsNonRoot. `adduser pwuser` after
# Ubuntu's own uid 1000 gives 1001; the build stops if that ever changes.
RUN test "$(id -u pwuser):$(id -g pwuser)" = "1001:1001"
USER 1001:1001
EXPOSE 3000
CMD ["node", "/opt/lab-browser/server.js"]
