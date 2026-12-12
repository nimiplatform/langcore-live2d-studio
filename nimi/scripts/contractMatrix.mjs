// Offline comparison of named SVG trials. Only jobs with a returned SVG belong here.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const [study, ...names] = process.argv.slice(2);
assert.ok(
  study && names.length && names.every((name) => /^[a-zA-Z0-9_-]+$/.test(name)),
  'Pass a study directory and the names of its trial folders.',
);
assert.equal(new Set(names).size, names.length);
const read = (...keys) => readFileSync(join(study, ...keys));
const optional = (...keys) => (existsSync(join(study, ...keys)) ? JSON.parse(read(...keys)) : null);
const csv = (file, rows) => {
  const keys = [...new Set(rows.flatMap(Object.keys))];
  const cell = (v) => '"' + String(v ?? '').replaceAll('"', '""') + '"';
  writeFileSync(
    join(study, file),
    [keys.join(','), ...rows.map((r) => keys.map((k) => cell(r[k])).join(','))].join('\n') + '\n',
  );
};

const trials = [],
  joints = [],
  clips = [],
  expressions = [],
  proportions = [];
const paths = [
  'eye_R_iris',
  'eye_R_highlight_main',
  'eye_L_iris',
  'eye_L_highlight_main',
  'mouth_teeth',
  'mouth_tongue',
];
for (const trial of names) {
  const digest = createHash('sha256').update(read(trial, 'source.svg')).digest('hex');
  const receipt = optional(trial, 'initial/summary.json');
  const split = optional(trial, 'separated/summary.json');
  const report = optional(trial, 'initial/qa/contract.json');
  const recorded = receipt ?? optional(trial, 'initial/failure.json');
  assert.equal(recorded?.sourceSha256, digest, trial);
  if (split) assert.equal(split.sourceSha256, digest);
  if (!receipt || !report) {
    trials.push({
      trial,
      sha256: digest,
      rawGate: false,
      failure: recorded?.error ?? 'Missing contract diagnostics',
    });
    continue;
  }
  assert.equal(receipt.mode, 'raw');
  assert.equal(report.manualMappings, 0);
  const measured = optional('compare', trial, 'measurements.json');
  for (const [i, values] of (measured?.metrics ?? []).entries()) {
    const relative = i ? measured.percentChanges[i - 1] : null;
    const pct = Object.fromEntries(
      Object.entries(relative ?? {})
        .filter(([k]) => k !== 'name')
        .map(([k, v]) => [k + 'ChangePct', v]),
    );
    proportions.push({ trial, ...values, ...pct });
  }
  for (const group of report.nativeOpacity) {
    const error = report.registered.find((v) => v.id === group.id);
    expressions.push({ trial, ...group, ...error });
  }
  for (const pose of optional(trial, 'initial/qa/seams.json')?.poses ?? []) {
    for (const { pair, ...metric } of pose.pairs)
      joints.push({ trial, pose: pose.pose, upper: pair[0], lower: pair[1], ...metric });
  }
  const stress = receipt.clips ?? [];
  const sweep = optional(trial, 'gaze/qa/gaze.json') ?? [];
  const checks = [];
  for (const probe of [...stress, ...sweep]) {
    for (const child of probe.perChild) {
      const row = { trial, frame: probe.frame ?? 'stress', mask: probe.mask, ...probe.pose, ...child };
      clips.push(row);
      checks.push(row);
    }
  }
  const measuredClips = paths.filter((id) => checks.some((c) => c.id === id && c.changedInside > 0));
  const leaks = checks.reduce((n, v) => n + v.changedOutside, 0);
  const withoutMask = checks.reduce((n, v) => n + v.visibleWithoutMask, 0);
  const clipPass = measuredClips.length === paths.length && !leaks && !withoutMask;
  const counts = receipt.seams?.counts;
  const jointPass = !!counts?.passed && counts.failed === 0;
  const psd = optional(trial, 'initial/export/psd-check.json');
  const splitArt =
    split?.hiddenPass &&
    split.clips?.length === 3 &&
    split.clips.every((v) => v.changedInside && !v.changedOutside && !v.visibleWithoutMask);
  const rawGate = !!(
    receipt.ready &&
    clipPass &&
    jointPass &&
    psd?.count === receipt.parts &&
    psd?.matchingRGBA === receipt.parts
  );
  trials.push({
    trial,
    sha256: digest,
    parts: receipt.parts,
    leaves: report.totalLeaves,
    strict: report.strictLeaves,
    rate: report.strictRate,
    aliases: report.aliasCount,
    sideCorrections: report.sideCorrections.length,
    splits: report.spatialSplits,
    unknown: report.unknown,
    ...report.fallbacks,
    manual: report.manualMappings,
    missing: report.missing.join(' '),
    empty: report.emptyGroups.join(' '),
    unexpected: report.optional.unexpected.join(' '),
    expectedAbsent: report.optional.missingExpected.join(' '),
    sourceStructure: report.strictContract,
    strictV3: report.strictContract && receipt.nativeOpacityHits === 3,
    nativeOpacity: receipt.nativeOpacityHits,
    rawExpressions: report.hiddenPass,
    aligned: report.registered.filter((e) => e.aligned).length,
    splitCorrections: split?.displayCorrections.join(' '),
    separatedExpressions: split ? !!splitArt : null,
    maskedChildren: measuredClips.length,
    leakPixels: checks.length ? leaks : null,
    visibleWithoutMask: checks.length ? withoutMask : null,
    invisibleAtStress: checks
      .filter((c) => c.frame === 'stress' && !c.changedInside)
      .map((c) => c.id)
      .join(' '),
    rgbaMAE: receipt.static?.mae,
    changedPercent: receipt.static?.percent,
    quarterOverlap: receipt.quarterHeightMet,
    ...counts,
    rendered: receipt.rendered,
    rawGate,
    separatedGate: split ? !!(split.ready && splitArt && clipPass && jointPass) : null,
  });
}
csv('matrix.csv', trials);
csv('joints.csv', joints);
csv('expressions.csv', expressions);
csv('clips.csv', clips);
csv('proportions.csv', proportions);
writeFileSync(join(study, 'matrix.json'), JSON.stringify(trials, null, 2) + '\n');
console.table(
  trials.map(({ trial, strict, leaves, nativeOpacity, rendered, rawGate, separatedGate }) => ({
    trial,
    strict,
    leaves,
    nativeOpacity,
    rendered,
    rawGate,
    separatedGate,
  })),
);
