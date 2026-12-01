Runs the real Bivod panel in a browser against a fake Discord: no network, no account.

From the repo root: `python -m http.server 8765 --bind 127.0.0.1`, then open
http://127.0.0.1:8765/browser-test/index.html?fresh (drop `?fresh` to keep progress, e.g. to test a crash and resume).

Pick `ids-other-account.json` first (must be refused), then `ids-tiny.json` or `ids-demo.json` and press Start.
In the console, `offline = true` simulates an internet outage and `calls` lists every request Bivod made.
Channel ...002 and ...0001xx answer "no access", channel ...005 answers an unknown error.
