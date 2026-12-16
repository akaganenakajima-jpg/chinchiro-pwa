import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { classifyDice } from '../src/physics.js';

const origin = 'https://chinchiro-warikan.pages.dev';
const read = path => fs.readFileSync(path, 'utf8');

const pages = [
  {
    file: 'index.html',
    path: '/',
    title: 'チンチロ割り勘｜飲み会の会計をサイコロで決める｜割り勘ゲームズ',
    description: '割り勘ゲームズの「チンチロ割り勘」。ちんちろの出目で飲み会の会計を割り勘に。2〜20人・登録不要・無料で、サイコロを長押ししてスワイプで投げられます。',
  },
  {
    file: 'dice.html',
    path: '/dice',
    title: 'チンチロのサイコロ｜器に3個を投げる｜割り勘ゲームズ',
    description: '黒い器の3個のサイコロを長押しでつかみ、スワイプして離すと転がるちんちろの投球画面。割り勘に反映するときは、トップの「名前順に振る」から開きます。',
  },
  {
    file: 'guide.html',
    path: '/guide',
    title: 'チンチロ割り勘の使い方｜2万円を4人で割る例つき｜割り勘ゲームズ',
    description: '割り勘ゲームズの「チンチロ割り勘」の使い方。参加者と会計を入れて、サイコロの出目で飲み会の割り勘を決める手順と、役ごとの倍率を紹介します。',
  },
  {
    file: 'feedback.html',
    path: '/feedback',
    title: 'ご要望・不具合の連絡｜割り勘ゲームズ',
    description: '割り勘ゲームズ(チンチロ割り勘)へのご要望・不具合のご連絡先です。',
  },
];

function tags(html, name) {
  return html.match(new RegExp(`<${name}\\b[^>]*>`, 'gi')) ?? [];
}

function attribute(tag, name) {
  return tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
}

function oneMeta(head, key, value) {
  const matches = tags(head, 'meta').filter(tag =>
    attribute(tag, 'name') === key || attribute(tag, 'property') === key
  );
  assert.equal(matches.length, 1, `exactly one ${key}`);
  assert.equal(attribute(matches[0], 'content'), value, key);
}

for (const page of pages) {
  test(`${page.file}: metadata is complete, unique and in head`, () => {
    const html = read(page.file);
    const head = html.match(/<head>([\s\S]*?)<\/head>/i)?.[1];
    assert.ok(head, 'explicit head is required');

    const titles = [...head.matchAll(/<title>([^<]*)<\/title>/g)];
    assert.equal(titles.length, 1);
    assert.equal(titles[0][1], page.title);

    oneMeta(head, 'description', page.description);
    oneMeta(head, 'og:type', 'website');
    oneMeta(head, 'og:site_name', '割り勘ゲームズ');
    oneMeta(head, 'og:title', page.title);
    oneMeta(head, 'og:description', page.description);
    oneMeta(head, 'og:url', origin + page.path);
    oneMeta(head, 'og:image', origin + '/og.png');
    oneMeta(head, 'twitter:card', 'summary_large_image');

    const canonicals = tags(head, 'link').filter(tag =>
      attribute(tag, 'rel') === 'canonical'
    );
    assert.equal(canonicals.length, 1);
    assert.equal(attribute(canonicals[0], 'href'), origin + page.path);

    if (page.path === '/feedback') {
      oneMeta(head, 'robots', 'noindex');
    } else {
      assert.doesNotMatch(head, /content="[^"]*\bnoindex\b/i);
    }

    assert.doesNotMatch(html, /第一弾|application\/ld\+json/);
  });
}

test('Search Console verification stays in the home head', () => {
  const head = read('index.html').match(/<head>([\s\S]*?)<\/head>/i)?.[1];
  assert.ok(head);
  oneMeta(
    head,
    'google-site-verification',
    'nNZcTPg8l-GNZ2Wa-hjwO57fZGhbvSgi3uHuKNN3x_s'
  );
});

test('sitemap contains exactly the three indexable canonical URLs', () => {
  const xml = read('sitemap.xml');
  assert.match(xml, /xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9"/);
  assert.deepEqual(
    [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]),
    [origin + '/', origin + '/dice', origin + '/guide']
  );
  assert.doesNotMatch(xml, /feedback|guide\/rules|guide\/iphone/);

  const robots = read('robots.txt');
  assert.match(robots, /^User-agent: \*$/m);
  assert.match(robots, /^Sitemap: https:\/\/chinchiro-warikan\.pages\.dev\/sitemap\.xml$/m);
  assert.doesNotMatch(robots, /^Disallow:\s*\/feedback/m);
});

test('home keeps the original linked-game action and exposes the information pages', () => {
  const html = read('index.html');
  const firstNav = html.match(/<nav class="app-nav"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
  assert.ok(firstNav);
  assert.match(firstNav, /href="\.\/dice\.html\?mode=split"/);
  assert.doesNotMatch(firstNav, /href="\/guide"/);
  assert.match(html, /href="\/guide"/);
  assert.match(html, /href="\/feedback"/);
  assert.match(read('dice.html'), /href="\/guide"/);
});

test('guide provides both calculator and standalone game links', () => {
  const html = read('guide.html');
  assert.equal((html.match(/class="primary-link" href="\/"/g) ?? []).length, 2);
  assert.match(html, /href="\/dice"/);
  assert.match(html, /href="\/feedback"/);

  for (const heading of [
    '使い方は4ステップ',
    '振り直し回数と出目ストとは',
    '役と負担倍率',
    '計算例',
    '端数が出たときの扱い',
    '間違えたときの直し方',
  ]) {
    assert.ok(html.includes(`<h2>${heading}</h2>`), heading);
  }
  assert.match(html, /全員がピンゾロ/);
  assert.match(html, /4,000円×3人/);
  assert.doesNotMatch(html, /guide\/rules|guide\/iphone/);
});

test('guide role table agrees with the application weights and role IDs', () => {
  const source = read('index.html');
  const expression = source.match(/const roles=(\[[^\r\n]*\]);/)?.[1];
  assert.ok(expression);

  const roles = JSON.parse(
    vm.runInNewContext(`JSON.stringify(${expression})`)
  );

  assert.equal(classifyDice([4, 5, 6]).roleIndex, 2);
  assert.equal(classifyDice([2, 2, 4]).roleIndex, 5);

  const html = read('guide.html');
  const rows = [...html.matchAll(
    /<tr data-role="(\d+)"><th scope="row">([^<]+)<\/th><td>([^<]+)<\/td><\/tr>/g
  )];
  assert.equal(rows.length, roles.length);
  assert.equal(new Set(rows.map(row => row[1])).size, roles.length);

  for (const [, id, label, value] of rows) {
    const [expectedLabel, weight] = roles[Number(id)];
    assert.equal(label, expectedLabel);
    assert.equal(
      value,
      weight === 0 ? '無料（0倍）' :
      weight === 10 ? '1/3倍' :
      `${(weight / 30).toFixed(1)}倍`
    );
  }

  const script = source.match(/<script>([\s\S]*?)<\/script>/)[1];
  const context = vm.createContext({
    document: { getElementById() {} },
    localStorage: { getItem: () => null },
  });
  vm.runInContext(script.slice(0, script.indexOf('function render()')), context);
  const result = vm.runInContext(`
    state.total = 20000;
    state.unit = 1;
    state.n = 4;
    state.p.forEach((p, i) => p.r = i < 3 ? 2 : 5);
    JSON.stringify(calc());
  `, context);
  assert.deepEqual(JSON.parse(result), [4000, 4000, 4000, 8000]);
});

test('feedback only links to the fixed Google Form and does not read application data', () => {
  const html = read('feedback.html');
  const externalLinks = tags(html, 'a').filter(tag =>
    /^(?:https?:)?\/\//.test(attribute(tag, 'href') ?? '')
  );
  assert.equal(externalLinks.length, 1);

  const link = externalLinks[0];
  assert.equal(attribute(link, 'href'), 'https://forms.gle/eBZCNDi3bk2rQDvJ7');
  assert.equal(attribute(link, 'target'), '_blank');
  assert.equal(attribute(link, 'rel'), 'noopener noreferrer');

  assert.doesNotMatch(html, /<(?:iframe|form)\b/i);
  const scripts = tags(html, 'script');
  assert.equal(scripts.length, 1);
  assert.equal(attribute(scripts[0], 'src'), '/pwa.js');
  assert.doesNotMatch(
    html + read('pwa.js'),
    /localStorage|sessionStorage|indexedDB|ChinchiroRounds|sendBeacon|XMLHttpRequest/
  );
  assert.match(html, /オンラインで開いてください/);
});

test('reading pages allow magnification and use only local scripts and styles', () => {
  for (const file of ['guide.html', 'feedback.html']) {
    const html = read(file);
    assert.match(html, /<html lang="ja" data-reading-page>/);
    assert.doesNotMatch(html, /user-scalable=no|maximum-scale=1/);
    assert.match(html, /href="\/info\.css"/);

    for (const tag of tags(html, 'script')) {
      assert.equal(attribute(tag, 'src'), '/pwa.js');
    }
    for (const tag of tags(html, 'link')) {
      if (attribute(tag, 'rel') === 'stylesheet') {
        assert.equal(attribute(tag, 'href'), '/info.css');
      }
    }
  }
});

test('shared OGP image is a 1200 by 630 PNG at the public root', () => {
  const image = fs.readFileSync('og.png');
  assert.deepEqual([...image.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(image.readUInt32BE(16), 1200);
  assert.equal(image.readUInt32BE(20), 630);
});
