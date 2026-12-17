import { beforeEach, describe, expect, it } from 'vitest';
import { createRepositories, openMemoryDatabase, type Db } from '../../database';
import { inTransaction } from '../../database/connection';
import { BookmarkService } from '../../electron/main/bookmarks/bookmark-service';
import { countBookmarks, decodeEntities, exportJson, exportNetscapeHtml, parseJson, parseNetscapeHtml, type TreeNode } from '../../shared/bookmarks/formats';
import { normalizeBookmarkUrl } from '../../shared/bookmarks/url';

function make(): { db: Db; svc: BookmarkService } {
  const db = openMemoryDatabase();
  return { db, svc: new BookmarkService(createRepositories(db).bookmarks, (fn) => inTransaction(db, fn)) };
}

const SAMPLE: TreeNode[] = [
  { type: 'bookmark', title: 'Root <b>link</b> & "co"', url: 'https://example.com/?a=1&b=2' },
  {
    type: 'folder',
    name: 'Dev & Ops',
    children: [
      { type: 'bookmark', title: 'MDN', url: 'https://developer.mozilla.org/' },
      { type: 'folder', name: 'Nested', children: [{ type: 'bookmark', title: 'Ünïcode 日本', url: 'https://example.org/日本' }] },
    ],
  },
  { type: 'folder', name: 'Empty', children: [] },
];

const strip = (nodes: TreeNode[]): unknown =>
  nodes.map((n) => (n.type === 'folder' ? { type: 'folder', name: n.name, children: strip(n.children) } : { type: 'bookmark', title: n.title, url: normalizeBookmarkUrl(n.url) }));

describe('bookmark URL policy', () => {
  it('accepts http(s) only and strips credentials', () => {
    expect(normalizeBookmarkUrl('https://u:p@a.test/x')).toBe('https://a.test/x');
    for (const u of ['javascript:alert(1)', 'data:text/html,x', 'file:///c:/x', 'devbrowser://newtab', 'ftp://a', '', 'x'.repeat(9000)]) {
      expect(normalizeBookmarkUrl(u)).toBeNull();
    }
  });
});

describe('BookmarkService', () => {
  let svc: BookmarkService;
  beforeEach(() => {
    svc = make().svc;
  });

  it('adds, edits, moves and removes', () => {
    const f = svc.createFolder('Reading');
    const b = svc.add({ url: 'https://a.test/', title: ' A  title ' });
    expect(b.title).toBe('A title');
    expect(svc.update(b.id, { title: 'Renamed', folderId: f.id })).toMatchObject({ title: 'Renamed', folderId: f.id });
    expect(() => svc.update(b.id, { url: 'javascript:1' })).toThrow();
    expect(() => svc.add({ url: 'https://a.test/', folderId: 'missing' })).toThrow();
    svc.remove(b.id);
    expect(svc.list().bookmarks).toHaveLength(0);
  });

  it('toggle adds then removes a page bookmark (Ctrl+D)', () => {
    expect(svc.toggle('https://a.test/p', 'Page')).toMatchObject({ bookmarked: true });
    expect(svc.isBookmarked('https://a.test/p')).toBe(true);
    expect(svc.toggle('https://a.test/p', 'Page')).toEqual({ bookmarked: false });
    expect(svc.isBookmarked('https://a.test/p')).toBe(false);
    expect(() => svc.toggle('devbrowser://newtab', 'x')).toThrow();
  });

  it('prevents folder cycles and cascades deletes', () => {
    const a = svc.createFolder('A');
    const b = svc.createFolder('B', a.id);
    expect(() => svc.moveFolder(a.id, b.id)).toThrow(/itself/);
    expect(() => svc.moveFolder(a.id, a.id)).toThrow();
    svc.add({ url: 'https://x.test/', folderId: b.id });
    svc.removeFolder(a.id);
    expect(svc.list()).toEqual({ folders: [], bookmarks: [] });
  });

  it('searches by title and url', () => {
    svc.add({ url: 'https://docs.test/guide', title: 'Handbook' });
    expect(svc.search('handb')).toHaveLength(1);
    expect(svc.search('docs.test')).toHaveLength(1);
    expect(svc.search('   ')).toEqual([]);
  });
});

describe('bookmark import/export', () => {
  it('JSON round trip preserves structure through a database', () => {
    const a = make().svc;
    a.importTree(SAMPLE);
    const parsed = parseJson(exportJson(a.exportTree(), new Date(0)));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const b = make().svc;
    expect(b.importTree(parsed.children)).toMatchObject({ bookmarks: 3, folders: 3, duplicates: 0 });
    expect(strip(b.exportTree())).toEqual(strip(a.exportTree()));
    expect(strip(b.exportTree())).toEqual(strip(SAMPLE));
  });

  it('Netscape HTML round trip preserves structure, escaping and unicode', () => {
    const a = make().svc;
    a.importTree(SAMPLE);
    const html = exportNetscapeHtml(a.exportTree());
    expect(html.startsWith('<!DOCTYPE NETSCAPE-Bookmark-file-1>')).toBe(true);
    expect(html).not.toContain('<b>link</b>');
    const parsed = parseNetscapeHtml(html);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const b = make().svc;
    b.importTree(parsed.children);
    expect(strip(b.exportTree())).toEqual(strip(SAMPLE));
  });

  it('parses a Chrome-style export and drops unsafe links', () => {
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1><TITLE>Bookmarks</TITLE><H1>Bookmarks</H1>
<DL><p>
  <DT><H3 ADD_DATE="1" PERSONAL_TOOLBAR_FOLDER="true">Bookmarks bar</H3>
  <DL><p>
    <DT><A HREF="https://good.test/?q=1&amp;r=2" ADD_DATE="1700000000">Good &amp; fine</A>
    <DT><A HREF="javascript:alert(1)">Evil</A>
    <DT><A HREF="data:text/html,hi">Data</A>
    <DT><A HREF="file:///etc/passwd">File</A>
  </DL><p>
  <DT><A HREF="https://top.test/">Top</A>
</DL><p>`;
    const r = parseNetscapeHtml(html);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.skipped).toBe(3);
    expect(countBookmarks(r.children)).toBe(2);
    const bar = r.children[0];
    expect(bar).toMatchObject({ type: 'folder', name: 'Bookmarks bar' });
    if (bar?.type === 'folder') expect(bar.children[0]).toMatchObject({ title: 'Good & fine', url: 'https://good.test/?q=1&r=2', addedAt: 1_700_000_000_000 });
    expect(r.children[1]).toMatchObject({ type: 'bookmark', title: 'Top' });
  });

  it('rejects malformed, foreign and oversized files', () => {
    expect(parseJson('{nope').ok).toBe(false);
    expect(parseJson('{"format":"other","version":1,"children":[]}').ok).toBe(false);
    expect(parseJson(JSON.stringify({ format: 'devbrowser-bookmarks', version: 1, children: [{ type: 'bookmark', title: 'x', url: 'https://a.test', extra: 1 }] })).ok).toBe(false);
    expect(parseNetscapeHtml('<html>no lists</html>').ok).toBe(false);
    expect(parseJson(' '.repeat(9 * 1024 * 1024)).ok).toBe(false);
  });

  it('merges folders, skips duplicates, ignores invalid urls, and is all-or-nothing', () => {
    const { svc, db } = make();
    svc.importTree(SAMPLE);
    expect(svc.importTree(SAMPLE)).toMatchObject({ bookmarks: 0, folders: 0, duplicates: 3 });
    svc.importTree([{ type: 'bookmark', title: 'bad', url: 'javascript:1' }]);
    expect(svc.list().bookmarks).toHaveLength(3);
    const before = db.prepare('SELECT COUNT(*) c FROM bookmarks').get();
    expect(() =>
      svc.importTree([
        { type: 'bookmark', title: 'new', url: 'https://new.test/' },
        { type: 'folder', name: '   ', children: [] },
      ]),
    ).toThrow();
    expect(db.prepare('SELECT COUNT(*) c FROM bookmarks').get()).toEqual(before);
  });

  it('decodes numeric and named entities', () => {
    expect(decodeEntities('a&amp;b &#65;&#x42; &lt;&gt; &quot;&#39; &bogus; &#0;')).toBe('a&b AB <> "\' &bogus; &#0;');
  });
});
