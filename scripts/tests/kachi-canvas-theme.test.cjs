'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const theme = require('../../kachi-canvas-theme-v1.js');

function relLum(hex) {
  const c = theme.parseCssColor(hex);
  assert.ok(c, `Invalid hex ${hex}`);
  const ch = [c.r, c.g, c.b].map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function contrast(a, b) {
  const la = relLum(a);
  const lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

test('kachi-canvas-theme-v1 maps light & legacy dark canvas fills into Kachi x Gold surfaces', () => {
  assert.equal(theme.mapColor('#ffffff', 'fill'), theme.PALETTE.card);
  assert.equal(theme.mapColor('#f7fbff', 'fill'), theme.PALETTE.card);
  assert.equal(theme.mapColor('#e8f1f8', 'fill'), theme.PALETTE.cardElevated);
  assert.equal(theme.mapColor('#071f32', 'fill'), theme.PALETTE.bg);
  assert.equal(theme.mapColor('#10344f', 'fill'), theme.PALETTE.card);
  assert.equal(theme.mapColor('#fff8ec', 'fill'), 'rgba(201, 162, 63, 0.13)');
  assert.equal(theme.mapColor('#dbe8fb', 'fill'), 'rgba(201, 162, 63, 0.15)');
  assert.equal(theme.mapColor('#adc9ee', 'fill'), 'rgba(232, 204, 125, 0.24)');
});

test('kachi-canvas-theme-v1 guarantees WCAG >= 4.5 contrast for all mapped text on Kachi Indigo & Card', () => {
  const legacyTextSamples = [
    '#ffffff',
    '#f0f6fb',
    '#0f172a',
    '#17364e',
    '#24435e',
    '#405f75',
    '#056d68',
    '#155cc0',
    '#b91f43',
    '#086c57',
    '#98500e',
    '#6941a0',
    '#79e4d1',
    '#f7cf70',
    '#ff9a91',
  ];
  for (const sample of legacyTextSamples) {
    const mapped = theme.mapColor(sample, 'text');
    assert.ok(mapped.startsWith('#'), `expected solid hex for text ${sample}, got ${mapped}`);
    const ratioBg = contrast(mapped, theme.PALETTE.bg);
    const ratioCard = contrast(mapped, theme.PALETTE.card);
    assert.ok(ratioBg >= 4.5, `${sample} -> ${mapped} contrast on bg (${ratioBg.toFixed(2)}) must be >= 4.5`);
    assert.ok(ratioCard >= 4.5, `${sample} -> ${mapped} contrast on card (${ratioCard.toFixed(2)}) must be >= 4.5`);
  }
});

test('kachi-canvas-theme-v1 preserves Taiwan red-up / green-down semantics and maps borders to gold', () => {
  assert.equal(theme.mapColor('#d82243', 'fill'), theme.PALETTE.bull);
  assert.equal(theme.mapColor('#00805f', 'fill'), theme.PALETTE.bear);
  assert.equal(theme.mapColor('#086c57', 'text'), theme.PALETTE.bear);
  assert.equal(theme.mapColor('#056d68', 'text'), theme.PALETTE.goldLight);
  // High-legibility white primary text for body ink (both dark navy #17364e and light #f0f6fb)
  assert.equal(theme.mapColor('#17364e', 'text'), '#FFFFFF');
  assert.equal(theme.mapColor('#24435e', 'text'), '#FFFFFF');
  assert.equal(theme.mapColor('#f0f6fb', 'text'), '#FFFFFF');
  assert.equal(theme.mapColor('#405f75', 'text'), theme.PALETTE.washiMuted);
  assert.equal(theme.mapColor('#afcadc', 'stroke'), theme.PALETTE.goldBorder);
  assert.equal(theme.mapColor('#cbdbe7', 'stroke'), theme.PALETTE.goldGrid);
  assert.equal(theme.mapColor('#28627d', 'stroke'), theme.PALETTE.goldBorder);
  assert.equal(theme.mapColor('#155cc0', 'stroke'), theme.PALETTE.skyLine);
});
