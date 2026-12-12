import { HEIGHT, WIDTH } from './browserRigKit.ts';
import type { CharacterPlan } from './directorSchema.ts';
import type { OptionalLayerId, SheetId } from './layerCatalog.ts';
import type { Anchors, Point } from './types.ts';

// Exact native transparent RGBA + full-canvas coordinate lock block from nb3-part-decomposition.md §3.1.
export const TRANSPARENCY_AND_CANVAS = `Output: a PNG with a completely transparent background and a true alpha channel.
Everything outside the requested part must be fully transparent (alpha 0).
No checkerboard grid pattern, no solid white, black, grey or green background,
no drop shadow, no ground shadow, no frame or border.

Canvas lock: preserve 100% of the exact full-canvas 3:4 framing of the reference image
(864x1152), with the same pixel coordinates, scale and empty margins.
Do not crop, zoom, resize, rotate or recenter the part; it must sit exactly where it sits
in the reference so it can be stacked back onto the master sheet without moving.`;

function formatPoint(point: Point): string {
  return `(${((100 * point[0]) / WIDTH).toFixed(1)}%, ${((100 * point[1]) / HEIGHT).toFixed(1)}%)`;
}

function framingDirective(plan?: CharacterPlan): string {
  switch (plan?.framing) {
    case 'bust':
      return 'Keep the bust-up framing ending at the upper chest; do not extend downward to the waist or legs.';
    case 'waist':
      return 'Keep the waist-up framing ending at the waist; do not invent hips, thighs or legs.';
    case 'thighs':
      return 'Match the original crop exactly at the thighs or knees, including any visible skirt hem; do not extend the legs beyond the reference.';
    case 'full_body':
      return 'Keep the full-body framing from crown to shoes with balanced margins on all sides.';
    default:
      return 'Keep the original image crop, visible silhouette and character scale. If the portrait ends at the chest, waist or thighs, end at that same lower edge; do not invent feet, legs or extend the camera framing.';
  }
}

function hasOptional(plan: CharacterPlan | undefined, id: OptionalLayerId): string | undefined {
  return plan?.optionalLayers.find((layer) => layer.id === id)?.visualDescription;
}

export function buildSheetPrompt(
  sheet: SheetId,
  options: {
    plan?: CharacterPlan;
    anchors?: Anchors;
    fixInstruction?: string;
  } = {},
): string {
  const { plan, anchors, fixInstruction } = options;
  const optJacket = hasOptional(plan, 'opt_jacket_torso');
  const optSkirt = hasOptional(plan, 'opt_skirt_pleated');
  const optCatEars = hasOptional(plan, 'opt_cat_ears');
  const optTwintails = hasOptional(plan, 'opt_twintails');
  const optAhoge = hasOptional(plan, 'opt_ahoge');
  const optHeaddress = hasOptional(plan, 'opt_headdress');
  const optRibbons = hasOptional(plan, 'opt_ribbons');

  let instruction: string;

  switch (sheet) {
    case 'master_front': {
      const appearance = plan
        ? `Character appearance to preserve accurately: ${plan.characterSummary} Hair: ${plan.hairColorAndStyle}. Eyes: ${plan.eyeColor}. Outfit: ${plan.outfitSummary}.`
        : '';
      instruction = [
        'Create the canonical straight-on symmetrical front-facing character portrait for Live2D animation from the supplied character artwork.',
        'Preserve 100% of the character identity, face proportions, colors, hairstyle, clothing, accessories and clean anime cel-shading linework. Preserve long front curls overlapping the clothing, their original length and asymmetry.',
        'Center the level front-facing head, with both eyes wide open looking straight ahead, a small gentle closed smile, and both arms resting slightly apart from the torso in a relaxed symmetrical A-pose so sleeves never fuse into the torso or skirt.',
        framingDirective(plan),
        appearance,
        'Remove the entire background cleanly (no scenery, no backdrop color, no text, no watermark, no props or cast shadows).',
      ]
        .filter(Boolean)
        .join(' ');
      break;
    }

    case 'body_inner': {
      const exclusions: string[] = [
        'Remove the entire head/face above the upper neck, all hair (bangs, side locks, back hair, twintails), both arms/sleeves/hands, and any ears.',
      ];
      if (optJacket) {
        exclusions.push(
          `Remove the outer jacket/coat/vest (${optJacket}) completely and paint the complete inner shirt/blouse/top underneath cleanly across the chest and shoulders.`,
        );
      }
      if (optSkirt) {
        exclusions.push(
          `EXCLUDE the entire pleated outer skirt (${optSkirt}) including its flared hem and waistband. Instead illustrate a plain, fully opaque narrow straight underskirt of the same color under the blouse, covering the legs to just above the outer hem. Its sides must be well inside the original flared silhouette. No pleats or flared edges on this inner layer.`,
        );
      }
      if (optRibbons) {
        exclusions.push(
          `Remove the separate hanging ribbons/bows (${optRibbons}) and complete the garment fabric underneath them.`,
        );
      }
      instruction = [
        'Using the attached front master sheet as the exact reference, draw ONLY the inner clothed torso, neck, and lower body of this character.',
        exclusions.join(' '),
        'Reconstruct every area of collar, blouse, shoulders, and clothing that was hidden by hair, arms, or removed outer layers.',
        'For animation overlap, extend the collar and neck detail 28 pixels behind the chin. Keep the neck connected to the fully clothed torso.',
      ].join(' ');
      break;
    }

    case 'face_base': {
      instruction = [
        'Make a small featureless face base cel for this animation. Trace ONLY the original face contour on the master, in place at the TOP of the tall sheet. Preserve the jawline exactly. Do not enlarge the face to fill the canvas.',
        anchors ? `The chin is near ${formatPoint([anchors.neckPivot[0], anchors.neckPivot[1] - .18 * (anchors.eyeLCenter[0] - anchors.eyeRCenter[0])])}. Everything below the chin must stay transparent. Keep the face width about ${(210 * (anchors.eyeLCenter[0] - anchors.eyeRCenter[0]) / WIDTH).toFixed(1)}% of the canvas width.` : '',
        'Paint smooth, even skin across the entire forehead, temples, cheeks, and chin behind where bangs, eyebrows, eyes, nose, and mouth sit.',
        'Remove ALL facial features (no eyes, no lashes, no eyebrows, no nose, no mouth), remove BOTH ears, remove ALL hair (no bangs, no side locks, no back hair), remove the neck and body completely.',
        'Keep the exact head silhouette, cheek contour, and chin outline in the exact pixel coordinates of the reference.',
      ].join(' ');
      break;
    }

    case 'back_hair': {
      const twintailExclusion = optTwintails
        ? ` Exclude the separate long twintails/pigtails (${optTwintails}), because they are drawn on their own layer; paint only the central rear hair mass behind the head and neck.`
        : '';
      instruction = [
        'Using the attached front master sheet as the exact reference, draw ONLY the complete BACK HAIR mass behind the head, neck, and shoulders.',
        'Preserve the exact full length, width, curls, volume, color, and bottom silhouette of all rear hair from the crown down to the lowest hair tips.',
        'Inpaint the hidden central back hair continuously behind the face, neck, and upper shoulders so there is NO empty hole when the head turns.',
        `Remove the face, ears, front bangs, face-framing front side locks, neck, torso, clothing, and arms completely.${twintailExclusion}`,
      ].join(' ');
      break;
    }

    case 'arms': {
      instruction = [
        'Using the attached front master sheet as the exact reference, draw ONLY both complete ARMS, SLEEVES, and HANDS (viewer-left right arm and viewer-right left arm) at their exact full-canvas positions.',
        'Trace the outer contours on the reference. Keep shoulder tops, cuffs, fingertips and transparent margins in EXACTLY the same position and size. Do not lengthen arms or move the hands to the bottom of the canvas.',
        'Reconstruct the inner shoulder/armpit top edge of each sleeve cleanly rounded slightly inward so each arm can pivot behind the torso without ever showing a detached gap.',
        'Leave clean empty transparent space between the two arms (no torso, no jacket body, no chest, no hair, no head, no skirt, no legs).',
      ].join(' ');
      break;
    }

    case 'hair_bangs': {
      const excludeExtras: string[] = [];
      if (optCatEars) excludeExtras.push(`animal ears (${optCatEars})`);
      if (optAhoge) excludeExtras.push(`top ahoge hair tuft (${optAhoge})`);
      if (optHeaddress) excludeExtras.push(`headpiece/headdress (${optHeaddress})`);
      const extraClause = excludeExtras.length
        ? ` Also exclude ${excludeExtras.join(', ')}, which are drawn on separate layers.`
        : '';
      instruction = [
        'Using the attached front master sheet as the exact reference, draw ONLY the top crown hair cap and front forehead bangs.',
        'Keep the exact hair color, shading, parting, forehead strands, and exact pixel position on the full canvas.',
        `Remove the face, eyes, eyebrows, ears, long cheek-to-shoulder face-framing side locks, back hair, neck, and body completely.${extraClause}`,
      ].join(' ');
      break;
    }

    case 'hair_sides': {
      instruction = [
        'Using the attached front master sheet as the exact reference, draw ONLY the two face-framing SIDE HAIR LOCKS (viewer-left side lock and viewer-right side lock hanging beside the cheeks, jawline, and chest/shoulders).',
        'Trace only the narrow locks starting near the temples. Keep the same length, curl and placement on each side as the master. Preserve any left/right asymmetry. Do not include a mass of rear hair, enlarge, extend or spread the hair outside the portrait.',
        'Leave a clean transparent gap across the center forehead/face between the left and right side locks so the two side locks stay separate components.',
        'Remove the central forehead bangs, top crown cap, back hair, face, ears, neck, and body completely.',
      ].join(' ');
      break;
    }

    case 'expr_open': {
      instruction = [
        'Using the attached front master sheet as the exact reference, draw ONLY the isolated OPEN facial features in their exact full-canvas pixel positions:',
        '(1) two small rounded human ears on the outer edges of the cheeks, even when hidden by hair. Keep their top rims below the outer eyelash tips, with clear transparent space between every ear and lash;',
        optCatEars ? 'The triangular furry ears on TOP of the hair are an independent accessory. Exclude them entirely. The top of the canvas above the eyebrows must be fully transparent.' : '',
        '(2) both thin eyebrows above the eyes;',
        '(3) both complete OPEN eyes with white sclera, colored iris, a bright white primary catchlight and a smaller secondary reflection, crisp upper/lower lashes, and fine eyelid creases;',
        '(4) one small nose;',
        '(5) one OPEN smiling mouth showing a dark interior cavity, white upper teeth, pink tongue, and clean lip outline.',
        anchors ? `Trace the features in place on the original canvas. Together they occupy only about ${(240 * (anchors.eyeLCenter[0] - anchors.eyeRCenter[0]) / WIDTH).toFixed(1)}% of the canvas width. Leave the rest transparent.` : '',
        'Restore any brow/eye/ear edges that were hidden behind hair bangs.',
        'Everything else must be completely transparent: NO facial skin plate, NO cheek blush patch, NO hair, NO head outline, NO neck, NO body.',
        'Keep ears, eyebrows, eyes, nose, and mouth cleanly separated by transparent space.',
      ].join(' ');
      break;
    }

    case 'expr_alt': {
      const starryClause = plan?.hasStarryEyes
        ? 'Because this character has starry eye sparkles, also draw one small isolated star sparkle centered above each closed eyelid at a distance equal to half the eye spacing.'
        : 'Leave the area above the closed eyes completely transparent (no extra stars, marks, or dots).';
      const lidCenters = anchors && [anchors.eyeRCenter, anchors.eyeLCenter].map(([x, y]) => [Math.round(x), Math.round(y)]);
      instruction = [
        'Using the attached front master sheet as the exact reference, draw ONLY:',
        '(1) BOTH smoothly CLOSED relaxed smiling eyelids as crisp, clean dark curved lash arcs at the exact original eye positions (no open iris, no white sclera, no smudge, no leftover pupil);',
        lidCenters
          ? `On the ${WIDTH}x${HEIGHT} canvas center the dark arcs on the original pupils at (${lidCenters[0].join(', ')}) and (${lidCenters[1].join(', ')}), exactly ${lidCenters[1][0] - lidCenters[0][0]} px apart horizontally. Keep equal ink on both sides of each center. Avoid flaring or thickening the outer corners.`
          : '',
        '(2) one small rounded closed-to-pouting O/U lip shape at the exact original mouth position.',
        starryClause,
        'Everything else must be completely transparent: NO eyebrows, NO nose, NO ears, NO facial skin, NO hair, NO head or body.',
      ].join(' ');
      break;
    }

    case 'opt_jacket_torso': {
      instruction = [
        `Using the attached front master sheet as the exact reference, draw ONLY the outer torso jacket/coat/vest (${optJacket ?? 'outer torso jacket/vest'}), including lapels, collar, pockets, and buttons, WITHOUT sleeves/arms.`,
        'Keep the full shoulder panels from collar to sleeve seams, including the fabric hidden by hair. Leave out the sleeves and arms.',
        'Leave the open front inner blouse/shirt cutout transparent so the underlying body_inner shirt shows through cleanly. Exclude the rear collar hidden by the neck. No band or bridge of fabric across the throat: the left and right lapels must terminate separately at the sides of the neck.',
        'Remove the head, neck, hair, arms, hands, pants/skirt, and inner shirt completely.',
      ].join(' ');
      break;
    }

    case 'opt_skirt_pleated': {
      instruction = [
        `Using the attached front master sheet as the exact reference, draw ONLY the skirt (${optSkirt ?? 'pleated/flared skirt'}) from the waistband down to the full hem at its exact full-canvas position.`,
        'Reconstruct any part of the skirt hidden by arms, ribbons, or hair cleanly.',
        'Remove the torso, upper top, arms, hands, legs/tights below the hem, head, and hair completely.',
      ].join(' ');
      break;
    }

    case 'opt_cat_ears': {
      instruction = [
        `Using the attached front master sheet as the exact reference, draw ONLY the pair of animal ears (${optCatEars ?? 'pair of cat/animal ears'}) on top of the head at their exact full-canvas coordinates.`,
        'Trace the small ears directly over their original tips and bases at the crown. Leave the canvas below the crown empty. Preserve the transparent gap between them.',
        'Remove all hair, bangs, head, face, human ears, and body completely.',
      ].join(' ');
      break;
    }

    case 'opt_twintails': {
      instruction = [
        `Using the attached front master sheet as the exact reference, draw ONLY the left and right long twintails / pigtails (${optTwintails ?? 'pair of twintails'}) including their small hair ties at their exact full-canvas coordinates.`,
        'Keep the viewer-left and viewer-right twintails cleanly separated by transparent space in the middle.',
        'Remove the head, face, front bangs, side locks, central back hair, neck, and body completely.',
      ].join(' ');
      break;
    }

    case 'opt_ahoge': {
      instruction = [
        `Using the attached front master sheet as the exact reference, draw ONLY the single protruding top ahoge hair tuft (${optAhoge ?? 'top ahoge hair strand'}) rising above the crown at its exact full-canvas coordinate.`,
        'Extend its root 6 pixels downward cleanly so it connects seamlessly to the crown when bouncing.',
        'Remove all other hair, bangs, head, face, and body completely.',
      ].join(' ');
      break;
    }

    case 'opt_headdress': {
      instruction = [
        `Using the attached front master sheet as the exact reference, draw ONLY the headpiece / headdress / hair bow (${optHeaddress ?? 'headpiece or ribbon headdress'}) worn on the head at its exact full-canvas coordinates.`,
        'Remove all hair, face, ears, and body completely.',
      ].join(' ');
      break;
    }

    case 'opt_ribbons': {
      instruction = [
        `Using the attached front master sheet as the exact reference, draw ONLY the hanging decorative ribbon(s) / bow(s) (${optRibbons ?? 'hanging outfit ribbons or waist bow'}) at their exact full-canvas coordinates.`,
        'Remove all clothing, skirt, torso, arms, hair, and head completely.',
      ].join(' ');
      break;
    }
  }

  const parts: string[] = [];
  if (fixInstruction?.trim()) {
    parts.push(`User edit for this layer: ${fixInstruction.trim()}`);
  }
  parts.push(instruction);
  if (anchors && sheet !== 'master_front') {
    parts.push(
      `Full-canvas landmarks measured from upper-left: viewer-left eye at ${formatPoint(anchors.eyeRCenter)}, viewer-right eye at ${formatPoint(anchors.eyeLCenter)}, mouth at ${formatPoint(anchors.mouthCenter)}, head pivot at ${formatPoint(anchors.headPivot)}, neck at ${formatPoint(anchors.neckPivot)}.`,
    );
  }
  parts.push(TRANSPARENCY_AND_CANVAS);
  return parts.join('\n\n');
}
