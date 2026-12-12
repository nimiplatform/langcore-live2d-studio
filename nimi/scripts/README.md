# Offline SVG motion study and joint checks

Run from the Studio fork's `nimi/` directory with the existing App dependencies, Chrome with WebGL2 and a local Playwright installation. Set `PLAYWRIGHT_MODULE` to the absolute path of its `playwright/index.mjs` if Playwright is outside the module search path. FFmpeg with libx264 is needed only for `--video`.

```sh
node scripts/phase1.mjs "$INPUT" "$HOME/ai/langcore_live2d_studio_demo.jpg" "$OUT" --video
node scripts/measurePhase1.mjs "$OUT"
node scripts/phase1Figures.mjs "$OUT"
```

Use a fresh output folder for a new run. The first command expects `sunburst-vector.svg`, `sunburst-vector-full.png`, `sunburst-v2.zip` and `sunburst-v4.zip` in `$INPUT`. It loads the browser modules locally, blocks page HTTP and WebSocket requests, uses the bundled MediaPipe files and exercises the upstream renderer, physics engine and PSD exporter. It never submits generation or review work. The second command compares decoded PNGs, unpacks PSD channel data and emits all joint readings as CSV. The third makes labeled contact sheets.

For an App round trip, import `export/sunburst-svg.zip` with **Create → Project tools**. Use the same menu to export that character to `studio/reexport.zip` and **Layers → Export to VTS** to save `studio/studio-cubism.zip` under the output folder. Rerun the measurement command to verify the stored rig, images, fresh identity and binary PSD against the local export.

## What is reusable

- `src/svgPoc/svgLayers.ts` isolates painted leaves while retaining their ancestors, definitions and styles. It splits explicitly assigned absolute-move subpaths and preserves interleaved paint runs. Do not split compound fills with holes. Effects such as group opacity across separately extracted children can change the composite. Inspect both the source and reassembled pixels.
- `src/svgPoc/sunburst.ts` contains a manual map, pivots, two shadow choices and six test expression shapes for this exact SVG. The CLI verifies the source hashes. The complex JPEG test uses separate manual masks for visible regions and compares them with local landmark estimates. Neither map is a general illustration segmenter.
- `src/forge/stageQaRenderer.ts` draws independent alpha masks from the full rig so all shared anchors remain present. New textures override the corresponding saved assets. The gate checks measured joints before publishing a candidate. A missing measurement on an applicable joint blocks staging. Characters without the recognized part names have no such measurements.
- Neck measurements follow the attached body upwards. The raw gap count includes the shoulder-facing outer contours. A strictly tapering gap open to the side and at most 10% of the sampled width is counted separately. Contact measurements for sleeves and shoulders include free outer edges, so their raw non-contact area alone is not a failure. See `seamQa.ts` for the contact and interior-break conditions.
- Explicit `[neck:high-collar]` or `[neck:scarf]` markers in the outfit summary, or named visible garment parts such as `collar_high` and `scarf`, exempt only the skin check and extension. A descriptive mention of a scarf is insufficient. A jaw reported as uncertain stays at its original coordinates. An uncertain calibration and a measured joint are independent diagnostics.

## Wave 2A · Named SVG trials

Use the original JPEG in the **Image generation** workspace of a registered Nimi Lab. The exact prompts are in [contractPrompt.ts](../src/svgPoc/contractPrompt.ts). Print a version with the following command. It makes no model request.

```sh
node --input-type=module -e "import { SVG_PROMPTS } from './src/svgPoc/contractPrompt.ts'; process.stdout.write(SVG_PROMPTS.v2)"
```

Each paid submission in this study used one reference, 864x1152, max quality and SVG output. Keep the primary SVG bytes immutable and check the hash against the job details in Lab. In the commands below, `RUN` is a fresh folder containing that `source.svg`, `REFERENCE` the original raster path and `LABEL` a unique ASCII ID using letters, digits, hyphens or underscores. All post-processing uses local Chrome offline. Keep the initial report even when the file is unusable.

```sh
node scripts/contractTrial.mjs --self-test
node scripts/contractTrial.mjs "$RUN/source.svg" "$RUN/initial" "$LABEL"
node scripts/contractFigures.mjs "$RUN/initial" "$REFERENCE"
node scripts/contractTrial.mjs "$RUN/source.svg" "$RUN/separated" "$LABEL-split" --separate --video
node scripts/contractFigures.mjs "$RUN/separated" "$REFERENCE"
```

- The contract parser accepts self-contained static SVG with explicit vector geometry and a zero-origin 864 × 1152 viewBox. It identifies the nearest legal paint group and records container membership. Tight extents come from the transformed vector paint rendered at 2×, including strokes and clipping. Group names, mirrors and bounds supply the rig. No drawing index or sample digest supplies a semantic assignment.
- Compare `qa/contract.json`, `qa/source.json`, `qa/seams.json`, `qa/stencil.json` and `summary.json`. An exact name hit is separate from source conformance, visual overlap, expression registration and ability to load a character. A diagnostic ZIP can render even when the source fails the hidden-state test. The quarter-face overlap test is stricter than the dynamic disconnection test.
- The optional visibility control separates existing replacement XML into `export/expressions.json` and an independently viewable `export/neutral.svg`. It restores artwork in each original slot for `export/derived.svg`. Missing or ambiguous slots block this control. It does not synthesize any strokes or repair misregistration. Check the change list and compare the decoded layers before preferring the resulting avatar.
- For a Studio round trip, place the re-exported character and Cubism package in the selected trial directory under `studio/reexport.zip` and `studio/studio-cubism.zip`. Run `node --input-type=module -e "import {verifyPsd} from './scripts/verifyPsd.mjs'; verifyPsd(process.argv[1])" "$RUN/separated"`. The verifier decodes PSD PackBits planes and checks every texture and its placement.
- `contractSummary.mjs <study>` aggregates final `submissions/attempt-N.json` receipts and `runN/` folders. `expressionComparison.mjs <study>` compares raw and separated renders from the same jobs. `measurePortrait.mjs <observation-folder>` produces eye-distance-normalized comparison boards from post-render measurements. None of those observations are read by the parser.

## Wave 3 · Body types and costumes

Use `SVG_PROMPTS.v3` for the five independent first trials. Before viewing a generated SVG, describe only visible clothing and definitely absent optional groups in `traits.json`. The following example describes a trouser-wearing character with a scarf and no headdress. The tags audit the result. They cannot assign leaves, alter pivots, hide paint or waive a seam check.

```json
{"bottom":"pants","cover":"scarf","absent":["headdress_main","cat_ear_L","cat_ear_R"]}
```

The following commands run offline. Keep the unedited `source.svg` under each trial directory, use a new folder for any retest and preserve the raw receipts before running the separation control. A missing anchor or replacement may leave only diagnostics. Record that failure instead of supplying a substitute.

```sh
RUN="$OUT/$LABEL"
node scripts/contractTrial.mjs "$RUN/source.svg" "$RUN/initial" "$LABEL" --traits="$RUN/traits.json" --video
node scripts/contractFigures.mjs "$RUN/initial" "$REFERENCE"
node scripts/contractTrial.mjs "$RUN/initial/export/character.zip" "$RUN/gaze" "$LABEL" --gaze
node scripts/contractTrial.mjs "$RUN/initial/export/character.zip" "$RUN/collar" "$LABEL" --collar
node scripts/contractTrial.mjs "$RUN/source.svg" "$RUN/separated" "$LABEL-split" --traits="$RUN/traits.json" --separate
node scripts/contractMatrix.mjs "$OUT" A1 A2 A3 A4 A5
```

- Supply only trials with an actual SVG to the matrix command. It verifies the input digest and writes CSVs for conformance, expression placement, clipping, joint measurements and any available post-render proportion readings. Account for missing deliveries separately in the submission ledger.
- A native opacity hit requires one exactly named, painted replacement group with its own `opacity="0"`. Also check registration and visible pixels. The diagonal stress test can clip a small highlight completely. The separate gaze sweep looks for a positive in-mask control in neutral and both captured gaze poses. Check the contact sheets for excessive iris travel even if no pixels escape.
- Missing sleeve and skirt connections are inapplicable. Direct shoulder contacts and available trouser joins are measured. An explicit visible high collar or scarf exempts only the skin connection. Raw contact counts, exemptions and inapplicable rows remain distinct.
- The separate collar check replays the bare pair, the pair with collar layers and the complete pose. It shows how many bare gaps the clothing covers, which remaining pixels have a clear horizontal path to a canvas edge, and how many remain transparent in the full frame. This evidence does not override a conflicting clothing tag.
- For proportions, put `readings.json` under `$OUT/compare/$LABEL` and run `measurePortrait.mjs` on that folder. Set `columns` to the number of views per row and put the reference first. Each image has a name, path relative to the folder, pixel scale, two pupil centers in `eyes`, horizontal segments `[left,right,y]` for cheek, hair, shoulders and belt, and optional `figure` coordinates `[crownY,chinY,soleY]`. Omit the latter for cropped or seated references. All landmarks are observations of finished images.

## Studio vector creation

Run the same conversion and pre-publication checks as **Create → Vector** on an already returned SVG. Run from this directory. No model or active workspace is required.

```sh
node scripts/contractTrial.mjs "$SOURCE" "$OUT" "$LABEL" --studio --video
```

The optional `--traits="$TRAITS"` argument supplies observed outfit details. Without that information a generated scarf or high collar needs review before waiving a skin check. The report in `qa/studio.json` gives the decision, expression provenance, failed or unmeasured joints and six independent mask checks. Each eye reading reports the minimum visible pixels across neutral and the four extreme diagonals. Verify `qa/preview.png` as well. The CLI emits a diagnostic ZIP even for a review candidate and never publishes a project version.

The signed-in sidebar follows the artist slot. It preserves the prompt, single reference, reserved submission ID and any received job ID in the project. Reopening an unfinished job observes the existing receipt. A confirmed refusal or failed job requires a separate user action to resubmit. Review candidates can be reconstructed from their original local SVG. Account-scoped project files retain the SVG and diagnostics, while portable Studio ZIPs keep the standard rig, pack, avatar and textures.
