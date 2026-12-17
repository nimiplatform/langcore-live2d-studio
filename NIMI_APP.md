# LangCore Live2D Studio

Move your pointer to turn the character’s head, try an expression, or use the sliders to adjust the eyes and mouth. Camera tracking runs locally with your permission.

## Create a character

Open Nimi at the screen edge to sign in and connect your computer. On a desktop-sized screen, open **Create** on the right, choose **New**, and pick a mode and artist. Drop, paste or upload PNG, JPEG or WebP artwork.

- **Vector (SVG)** redraws one reference as a front-facing character with 2× textures. It usually takes 5–9 minutes and can change the style and proportions. Choose an artist with reference input and SVG output, then select **Generate SVG**. If prompted, open the connection in Nimi Home → Cloud Services and set **SVG authoring** before retrying. Reference generation and SVG drawing can incur separate charges.
- **Layered (PNG)** uses a transparent PNG artist and a director with vision and tools. Refine the layer plan in chat. **Start making** requests a front portrait, eight basic sheets and up to three additional sheets. Without a compatible director, you can generate the nine basic images directly.

Reopening a project reconnects to existing jobs. Stopping prevents further requests, though a submitted job may still finish. Check the remaining PNG submission count before choosing **Continue generation**.

## Refine and save

In a layered SVG project, open **Project tools → View or edit a part**. Select a part, click its preview to set the bend center, then adjust tint or bend. Save the layer to run the stage checks on a new version. Use **Pick pivot** and apply the point separately. These changes edit the playback layer locally and preserve the original SVG. A newly drawn illustration can replace the local changes. Use version history to restore an earlier stage.

For SVG, describe a change and optionally attach one new reference. Confirm the request to redraw the entire character. A passing version goes straight on stage. If the checks flag a joint, expression or outfit issue, review the four poses before applying the candidate. An unreadable file cannot replace a character. Adjusting SVG landmarks and pivots uses no model calls.

For PNG, attach the stage or mark an area and send your notes to the director. A requested redraw can start immediately and generate up to three images. The studio shows four poses after each successful edit. The director can comment on them without triggering another redraw.

Open **Project tools** for the last five versions, ZIP import and export, part previews and local replacements. Move parts or recut saved source sheets with five landmarks without generating new images. Editing a demo or an imported character creates a private copy. Use **Layers** for the layered PSD and VTS package.

Before staging a creation or edit, Studio checks how the neck, arms and skirt connect during movement. If a joint fails, the current version stays on stage. Check the affected layers and landmarks. These local checks do not request a redraw. Review fine edges and unusual clothing in the preview.

Use **Project tools → Check and compare poses** to compare one or two ZIPs locally without importing them or using a model. Check the neck close-ups for color differences. Eye and mouth poses are previews only.

On desktop, turn on checks from other apps and authorize the recipient in Home. One operation accepts one or two Studio ZIPs and returns the local pose preview and neck checks. It does not open your library or edit your work. Continue editing and exporting in Studio.

## Data and costs

The current account’s App storage holds your projects, original SVG files, recent chat, attachments, previews and studio preferences. Your selected models receive the relevant requests and images, including attached backgrounds, other characters on stage and pose previews. Image and text requests may incur charges. Only use artwork you have permission to send. Modified demo artwork is for personal non-commercial use and may not be redistributed.

LangCore Live2D Studio is developed by Misakago and the LangCore community. Its source uses AGPL-3.0. Bundled character artwork uses CC BY-NC-ND 4.0 where specified. Brand names and marks belong to their respective owners. For help and the asset terms, see the [upstream project](https://github.com/Misakago/langcore-live2d-studio).
