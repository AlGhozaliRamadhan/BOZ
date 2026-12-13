import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Settings → Appearance → Surface swaps the card wash for one matte fill by
// redefining the two gradient anchors. That swap only holds while every panel
// paints those tokens through the `background:` shorthand — a longhand such as
// background-image or background-color cannot hold a solid colour where a
// gradient used to be, and the panel would silently render empty. Both the
// palette and that invariant are pinned here.

const tokens = readFileSync('src/app/styles/tokens.css', 'utf8');

function rule(selector: string): string {
  const start = tokens.indexOf(`${selector} {`);
  expect(start, `tokens.css is missing the ${selector} rule`).toBeGreaterThanOrEqual(0);
  const end = tokens.indexOf('}', start);
  return tokens.slice(start, end);
}

describe('flat surface tokens', () => {
  it('paints flat panels with one solid fill in dark mode', () => {
    const dark = rule("html[data-surface='flat']");

    expect(dark).toMatch(/--surface-gradient:\s*#[0-9a-fA-F]{3,8};/);
    expect(dark).toMatch(/--surface-gradient-hover:\s*#[0-9a-fA-F]{3,8};/);
    expect(dark).not.toMatch(/gradient\(/);
  });

  it('gives light mode its own flat pair instead of the dark fill', () => {
    const dark = rule("html[data-surface='flat']");
    const light = rule("html[data-theme='light'][data-surface='flat']");

    expect(light).toMatch(/--surface-gradient:\s*#[0-9a-fA-F]{3,8};/);
    expect(light).toMatch(/--surface-gradient-hover:\s*#[0-9a-fA-F]{3,8};/);
    expect(light).not.toMatch(/gradient\(/);
    expect(light).not.toBe(dark);
  });

  it('orients the flat palette like the theme it belongs to', () => {
    const fill = (source: string) => {
      const match = source.match(/--surface-gradient:\s*#([0-9a-fA-F]{6});/);
      expect(match).not.toBeNull();
      return Number.parseInt(match![1], 16);
    };

    expect(fill(rule("html[data-surface='flat']"))).toBeLessThan(
      fill(rule("html[data-theme='light'][data-surface='flat']")),
    );
  });

  it('orders the light pair after the dark one so both single-attribute rules are outranked', () => {
    const darkStart = tokens.indexOf("html[data-surface='flat'] {");
    const lightStart = tokens.indexOf("html[data-theme='light'][data-surface='flat'] {");

    expect(darkStart).toBeGreaterThanOrEqual(0);
    expect(lightStart).toBeGreaterThan(darkStart);
  });

  it('only paints the surface tokens through the background shorthand', () => {
    const longhandSurface = /\b(?:background-image|background-color|border-image)\s*:\s*[^;]*var\(--surface/;
    const offenders = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.css'))
      .map((file) => ({ file, source: readFileSync(join('src', file), 'utf8') }))
      .flatMap(({ file, source }) => source.split('\n')
        .map((line, index) => ({ file, line, number: index + 1 }))
        .filter(({ line }) => longhandSurface.test(line)));

    expect(offenders).toEqual([]);
  });
});
