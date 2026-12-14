# dtsse-doc-render

An unlicensed, API-compatible stand-in for Docmosis Tornado. It merges `<<...>>` Docmosis instructions in `.docx` templates and converts the result to PDF with headless LibreOffice. It is for local development and for the VPN-only AAT and preview deployments.

It is not Docmosis. A template that renders here has not been shown to work in Docmosis, so check anything that matters against the real service.

## Run

Requires Node 26 (or 24) and Yarn 4. Node 26 ships no corepack, so install Yarn yourself, for example `npm install -g corepack && corepack enable`.

```
yarn install
yarn build
yarn start        # listens on $PORT, default 8080
```

`yarn test`, `yarn test:coverage` and `yarn lint` run the unit tests and linter. `TEST_URL=http://localhost:8080 yarn test:smoke` checks a running instance.

## Endpoints

Every `/rs/*` endpoint is also served under `/api/*`. A path answers only the methods listed below; any other method gets 405 with an `Allow` header. Errors are `{"succeeded":false,"shortMsg":...,"longMsg":...}`.

| Endpoint | Behaviour |
| --- | --- |
| `GET /health`, `GET /health/liveness` | `{"status":"UP"}` |
| `GET /health/readiness` | 200 `{"status":"UP"}`, or 503 `{"status":"DOWN"}` when LibreOffice is unavailable |
| `GET /rs/status` | `{"ready":<LibreOffice available>,...}` |
| `GET /rs/ping` | 200 |
| `POST /rs/render` | JSON, form or multipart `{templateBase64 or templateFile or templateName, includes?, outputName, outputFormat?, devMode?, data}`; returns the PDF or docx. `templateName` alone is served from `TEMPLATES_DIR` when that is set. `accessKey` is accepted and ignored |
| `POST /rs/convert` | multipart `file`, `outputName`; returns a PDF |
| `/api/getTemplateStructure`, `/api/getSampleData` | 501 |

There is no access key. Without `TEMPLATES_DIR` there is no template store, and a render request with only `templateName` returns 400; with it, the template is read from that directory (see "Render by name from a template directory").

Output formats are `pdf` and `docx`. Docmosis also produces `doc`, `odt`, `html` and `txt`; a request for any of them here returns 400. When `outputFormat` differs from the `outputName` extension, the extension is appended to the download name, as Docmosis does. An `outputName` with no known extension and no `outputFormat` returns 400. When the conversion queue is full the service answers 503 with `Retry-After: 5`.

### Send the template with the request

`/rs/render` and `/api/render` take the template itself; nothing is stored. This is an extension of dtsse-doc-render, so use it only against this service.

- JSON: `templateBase64` holds the .docx bytes as base64. Standard and URL-safe alphabets both work, whitespace and newlines are ignored, and a `data:...;base64,` prefix is accepted.
- Multipart: a `templateFile` part carries the raw .docx bytes. `data` can be a plain field or a file part.
- `templateName` is optional and is used only as the name in error messages.
- Bytes that are not valid base64, or that do not start with the zip signature (`PK\x03\x04`), return 400.
- Base64 makes the request about 33% larger than the .docx, and the 50 MB body limit applies to the whole request. Use the multipart form for templates over roughly 35 MB. A field or file over the limit returns 413.

JSON:

```sh
curl -s localhost:8080/api/render -H 'content-type: application/json' \
  -d "$(jq -n --arg t "$(base64 -w0 T.docx)" --slurpfile d payload.json '{templateBase64:$t, outputFormat:"pdf", data:$d[0]}')" -o out.pdf
```

macOS `base64` has no `-w0`; use `base64 -i T.docx` instead (it does not wrap lines).

Multipart:

```sh
curl -s localhost:8080/api/render -F templateFile=@T.docx -F 'data=@payload.json;type=application/json' \
  -F outputFormat=pdf -o out.pdf
```

Render failures return HTTP 400 as Docmosis does, with the first problem in `shortMsg` and every problem in `longMsg`.

### Send included templates with the request

A template that calls `<<ref:Other.docx>>` or `<<refLookup:field>>` merges another template in at that point. Docmosis finds it in its store; this service has none, so the request carries every template it may name, under the name the tag uses:

- JSON, or a form field: `includes` is an object of template name to base64 `.docx` (in a form field, the object as a JSON string).
- Multipart: any number of file parts named `include`; each is named by its filename.
- Both can be used in one request. At most 100 includes, each a zip. A name the tag asks for that was not sent is looked for in `TEMPLATES_DIR` when that is set; otherwise, or when it is not there, it fails as Docmosis's missing template does: `Template Not found [name]`, in devMode written into the document in place of the tag. Includes count against the same zip size limits as the template.

```sh
curl -s localhost:8080/api/render -F templateFile=@Letter.docx -F include=@Letter-Header.docx -F include=@Appeal-Heading.docx \
  -F 'data=@payload.json;type=application/json' -F outputFormat=pdf -o out.pdf
```

`docs/template-language.md` says what an include keeps of the template it comes from, and what it cannot carry.

### Render by name from a template directory

Set `TEMPLATES_DIR` to a directory of `.docx` files and a render request that names a template without sending one reads it from there, as a Docmosis Tornado instance serves the templates in its template directory. A client that only ever renders by name, such as dg-docassembly, then needs nothing but a new base URL.

```sh
docker run -p 8080:8080 -v "$PWD/templates:/templates" -e TEMPLATES_DIR=/templates <image>
curl -s localhost:8080/rs/render -F templateName=CV-PCS-CLM-ENG-Claim-Pack.docx -F accessKey=x -F outputName=Claim.pdf \
  -F 'data={"claimant":"A"}' -F pdfTagged=true -o Claim.pdf
```

- The name is a `.docx` file name, not a path, so a name taken from request data by `refLookup:` can't open other files in the directory. A name that doesn't end in `.docx`, one with a path separator, `..` or an absolute path, a missing file, a name too long for the file system, a link that loops, and a symlink that leads outside the directory are all the same 400: `Template Not found [name]`. Subdirectories are not searched by name, but a file may be a symlink into one, so a Kubernetes ConfigMap or Secret volume mounted as `TEMPLATES_DIR` works.
- A template sent inline (`templateBase64`, `templateFile`) wins over the name, which is then used only in messages.
- `ref:` and `refLookup:` find an include in the directory when the request did not send it. An include sent with the request wins over a file of the same name.
- Files are read on every request, so adding or replacing a template takes effect at once. Templates and includes from the directory count against the same zip size limits as those sent with the request.
- A request with neither an inline template nor a `templateName` returns 400.
- A template that calls itself fails as Docmosis does, `Template Circular Reference: template [A.docx] is calling [A.docx]`, before it is merged once.
- If `TEMPLATES_DIR` is missing, is not a directory or cannot be read, the service logs the path and exits at startup. A file that exists but cannot be read (a permission or I/O error) returns 500, for an include as well as the template, naming the template and the error code, and so does a `.docx` that is not a zip; only a file that is not there is `Template Not found`.
- Without `TEMPLATES_DIR`, render-by-name returns 400.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `TEMPLATES_DIR` | unset | Directory of `.docx` templates that render requests may name by `templateName`, and that `ref:` falls back to. Unset: render-by-name is refused. A directory that is missing, not a directory or unreadable stops the service at startup |
| `SOFFICE_BIN` | `soffice` | LibreOffice binary |
| `SOFFICE_PROFILE_DIR` | `<tmpdir>/lo-profile` | Parent of the per-conversion profile directories |
| `SOFFICE_POOL_SIZE` | 2 | Concurrent conversions |
| `SOFFICE_TIMEOUT_MS` | 60000 | Per-conversion timeout |

## Fonts

The image carries the fonts of the Docmosis image (Fedora 40), file for file, so that line breaks and page counts match: the Microsoft core fonts including Calibri, Cambria and Tahoma, Open Sans, GNU FreeFont, Cantarell, Noto Sans, Source Code Pro, the X11 Type1 fonts, and the fonts LibreOffice 7.6.7.2 bundles. There are no Alpine font packages. `docker/fonts/install-fonts.sh` downloads each source, `sources.sha256` pins them, and `fonts.sha256` lists every installed font as taken from the running Docmosis image. The build fails if either check does not pass. `docker/fonts/99-docmosis.conf` makes fontconfig scan the same directories as Docmosis, and names the substitute LibreOffice 7.6 picks for a family neither image has (Noto Sans, or Cantarell for Segoe UI, Arial for Helvetica and so on), because LibreOffice 25.8 ignores fontconfig's default fallback and would choose Noto Serif.

`fc-match` returns the same file for every family in the template corpus as the Docmosis image does. To check, run `fc-match "<family>" file` in this container and in `docmosis-local`.

Book Antiqua, a commercial Monotype font that must not be committed here, is copied at build time from the private `hmctsprod.azurecr.io/docmosis/docmosis-unified` image, pinned by digest in the `DOCMOSIS_IMAGE` build arg, and checked against `fonts.sha256`. Local builds need `az acr login --name hmctsprod` first. `docker/fonts/BKANT.TTF` stays gitignored so a copy is never committed.

The `:latest@sha256` pin on that build arg is kept current by Renovate's `dockerfile` manager, which opens a digest-bump pull request. A Renovate digest bump that changes the font needs the sha256 updated.

## API specification

[`openapi.yaml`](openapi.yaml) is the OpenAPI 3.1 description of every endpoint, and the service serves it at `GET /openapi.yaml`. `src/openapi.test.ts` fails when it and the routes in `src/app.ts` disagree. Lint it with `npx @redocly/cli lint openapi.yaml`.

On every push to `master` that changes it, `.github/workflows/publish-openapi.yaml` converts it to JSON and publishes it to [`hmcts/cnp-api-docs`](https://github.com/hmcts/cnp-api-docs) as `docs/specs/dtsse-doc-render.json`, which is served at <https://hmcts.github.io/cnp-api-docs/api/dtsse-doc-render/>.

## Telemetry

Application Insights is on when `APPLICATIONINSIGHTS_CONNECTION_STRING` is set, which the chart reads from the `dtsse` key vault (`AppInsightsConnectionString`), and off when it is not, as locally and in tests. The cloud role is `OTEL_SERVICE_NAME`, which the chart sets to the release name so AAT, staging and each preview are told apart; it is `dtsse-doc-render` when unset. The server sends what is queued on SIGTERM and SIGINT, waiting at most 5 seconds.

It records, for each request, the route (never the query string or an unknown path), status and duration (499 when the client disconnected before the response was written), plus uncaught exceptions and unhandled rejections with their stack but not their message. Either one still ends the process with exit code 1, whether or not Application Insights is on. Custom telemetry:

| Name | Kind | Dimension |
| --- | --- | --- |
| `render.duration` | metric, ms | `outputFormat` |
| `convert.duration` | metric, ms | `outputFormat` |
| `merge.error` | event | `kind`: `limit`, `format` or `merge` |
| `limit.tripped` | event | `type`: `body`, `includes`, `entries`, `entryBytes`, `totalBytes`, `outputNodes`, `outputBytes` or `repeatItems` |
| `libreoffice.timeout` | event | |
| `conversion.failed` | event | |
| `conversion.rejected` | event | `reason`: `source_type`, `target_format` or `content_mismatch`, for a document or format refused before LibreOffice runs, answered with 400 |
| `conversion.busy` | event | |

Templates, data, file names and error messages are never sent, and console output is not collected.

## Run it locally

```
docker compose up --build
```

The service listens on http://localhost:8080.

### Point a service at it

| Service | Setting |
| --- | --- |
| civil, prl | `DOCMOSIS_TORNADO_URL=http://localhost:8080` and `DOCMOSIS_SERVICE_BASE_URL=http://localhost:8080` |
| ia | the `docmosis.endpoint` property, `http://localhost:8080` |

From inside another container use `http://host.docker.internal:8080`, or join the service to this compose network.

## Remote tests

`TEST_URL=http://localhost:8080 yarn test:smoke` and `yarn test:functional` run against any running instance.

The fixtures are real Docmosis templates, and their expected output is captured from a licensed Docmosis, not written by hand. A fixture is a directory `test/fixtures/src/<name>/` holding `document.xml` and `data.json` (and `header1.xml` if it has a header, and `styles.xml`, `numbering.xml`, `media/` and `rels.xml` (extra relationships) if it needs them).
- A fixture whose template calls `ref:` or `refLookup:` keeps the templates it includes in `includes/<name>.docx/`, one directory per template laid out the same way. `build.mjs` writes them to `test/fixtures/<fixture>.includes/<name>.docx`, the functional suite and `compare.mjs` send them, and `capture.mjs` copies them into Docmosis's store under that name, so give an include a name no other fixture uses.
- A merge fixture has an `expected.txt`, the merged text. The functional suite renders it as docx and PDF.
- A fixture whose name starts with `_` is one Docmosis rejects. It has an `error-phrase.txt` (hand-written: the phrase a rejection message must contain), `expected-error.txt` (Docmosis's status and message) and `expected-devmode.txt` (the document with the errors written in place). The functional suite checks the status and the phrase, and that devMode writes `Docmosis<N>` markers.

After editing a fixture, run `node test/fixtures/build.mjs` to rebuild the committed `.docx` files, then `node test/parity/capture.mjs` against a licensed Docmosis to rewrite the expected files. Read the diff of every `expected.txt`: if the output is not what the fixture is meant to show, fix the fixture.

## Checking parity with Docmosis

`test/parity/` compares this service with a licensed Docmosis. It is for local use and is not part of CI.

1. Start a licensed Docmosis from the workspace: `docmosis local start`. It listens on `http://127.0.0.1:18087` in the container `docmosis-local`.
2. Start this service: `docker compose up --build`, which listens on `http://localhost:8080`.
3. Have a directory of real Docmosis templates to hand; the template scripts below call it `<templates dir>`, and take templates from its `Base` folder.
4. Point the scripts at both. The Docmosis access key is read from the container's `DOCMOSIS_ACCESSKEY` unless `DOCMOSIS_ACCESS_KEY` is set.

```
export DOCMOSIS_URL=http://127.0.0.1:18087   # DOCMOSIS_CONTAINER=docmosis-local, DOCMOSIS_ACCESS_KEY optional
export DR_URL=http://localhost:8080
node test/parity/compare.mjs                 # every fixture on both, diffs printed; or name fixtures
node test/parity/templates.mjs <templates dir>/Base CV-UNS-DEC-ENG-01133 FL-PRL-APP-ENG-FL401-draft
node test/parity/capture.mjs                 # rewrite expected files from Docmosis
```

`compare.mjs` prints `same` or `DIFF` per fixture and exits 1 on any difference. `templates.mjs` generates sample data for real templates, renders each on both with devMode on and writes the data, both texts and a diff to a directory it prints. Docmosis caches templates by file mtime, so every template copied into it gets a fresh name; the scripts do this themselves. Templates are sent to this service inline.

### Visual parity

`test/parity/visual.mjs` measures how close this service's PDFs look to a licensed Docmosis's. It needs the same two backends as above, plus Docker for a throwaway image (`dtsse-doc-render-visual`, built once from `test/parity/visual/Dockerfile`: Alpine, poppler-utils and ImageMagick). Files go in and out with `docker cp`, so a remote Docker daemon works.

```
node test/parity/visual.mjs <templates dir>/Base CV-PCS-CLM-ENG-Defence-Form --out /tmp/vis
node test/parity/visual.mjs <templates dir>/Base --sample 120 --include names.txt --out /tmp/vis
node test/parity/fonts.mjs <templates dir>/Base --out /tmp/fonts.json
```

For each template it generates data (the generator is shared with `templates.mjs` in `datagen.mjs`), renders a PDF on both with devMode on, rasterises every page at 100 dpi and writes `summary.json` and `report.html` to `--out`, with the PDFs and page images under `work/<template>/`. `--sample N` draws a sample proportional by jurisdiction prefix (`CV-`, `FL-`, `TB-`, ...) and always includes the names in the `--include` file. `--jobs` sets render concurrency (default 3), `--reuse` re-analyses PDFs already in `--out` without rendering, and `VISUAL_FUZZ` the anti-alias colour tolerance (default 12%). Per template the summary has:

- page counts on each side;
- per-page mismatch, the percentage of pixels that differ beyond the tolerance, and the same as a share of inked pixels;
- structural shift: text lines from `pdftotext -bbox-layout` matched by text, with the median and maximum horizontal and vertical offset in points, and how many lines moved to another page. A large shift with a low mismatch is content that moved; a high mismatch with no shift is a font or rendering difference;
- the fonts embedded in each PDF (`pdffonts`) and the image count.

`report.html` lists every template and shows the worst pages side by side with a diff image. A template that fails to render on either backend is listed under `failed` and not measured. `fonts.mjs` counts the font families the templates ask for (`fontTable.xml` and `w:rFonts`) and tabulates what `fc-match` picks in each container.
