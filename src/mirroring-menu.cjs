function menuNodes(xml) {
  const nodes = [],
    stack = [];
  const decode = (s) =>
    s
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
  for (const match of xml.matchAll(/<\/?node\b[^>]*>/g)) {
    const tag = match[0];
    if (tag.startsWith('</')) {
      stack.pop();
      continue;
    }
    const attrs = Object.fromEntries(
      [...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], decode(m[2])]),
    );
    const values = [attrs.text, attrs['content-desc']].filter(Boolean);
    const points = attrs.bounds?.match(/-?\d+/g)?.map(Number);
    const bounds =
      points?.length === 4 && points[2] > points[0] && points[3] > points[1]
        ? {
            x: points[0],
            y: points[1],
            right: points[2],
            bottom: points[3],
            cx: (points[0] + points[2]) / 2,
            cy: (points[1] + points[3]) / 2,
          }
        : null;
    const node = {
      ...attrs,
      labels: [...values],
      bounds,
      depth: stack.length,
      ancestorIds: stack.map((n) => n['resource-id']).filter(Boolean),
    };
    for (const parent of stack) parent.labels.push(...values);
    nodes.push(node);
    if (!tag.endsWith('/>')) stack.push(node);
  }
  return nodes;
}
function navigationStep(xml, label) {
  const nodes = menuNodes(xml),
    focus = nodes
      .filter((n) => n.focused === 'true' && n.bounds)
      .sort((a, b) => b.depth - a.depth)[0];
  const candidates = nodes
    .filter(
      (n) =>
        n.enabled !== 'false' && n.bounds && n.labels.includes(label) && n.focusable === 'true',
    )
    .sort((a, b) => b.depth - a.depth);
  const target = candidates[0];
  if (!focus || !target) return null;
  if (focus.labels.includes(label)) return { focused: true };
  // Fire TV's featured banner reports full-screen bounds, overlapping the nav
  // row. Its center cannot determine a direction; Down exits to the Home tile.
  if (
    target['resource-id'] === 'com.amazon.tv.launcher:id/nav_bar_settings' &&
    [focus['resource-id'], ...focus.ancestorIds].includes(
      'com.amazon.tv.launcher:id/featured_item_rotator_view',
    )
  )
    return { key: 'KEYCODE_DPAD_DOWN', count: 1 };
  const f = focus.bounds,
    t = target.bounds,
    dy = t.cy - f.cy;
  if (Math.abs(dy) > Math.max(20, Math.min(t.bottom - t.y, f.bottom - f.y) / 2))
    return { key: dy > 0 ? 'KEYCODE_DPAD_DOWN' : 'KEYCODE_DPAD_UP', count: 1 };
  const row = [
    ...new Map(
      nodes
        .filter(
          (n) =>
            n.focusable === 'true' &&
            n.enabled !== 'false' &&
            n.bounds &&
            Math.abs(n.bounds.cy - t.cy) < 20,
        )
        .map((n) => [n.bounds.cx, n]),
    ).values(),
  ].sort((a, b) => a.bounds.cx - b.bounds.cx);
  const from = row.findIndex((n) => n.bounds.cx === f.cx),
    to = row.findIndex((n) => n.bounds.cx === t.cx);
  const count = from >= 0 && to >= 0 ? Math.min(12, Math.max(1, Math.abs(to - from))) : 1;
  return { key: t.cx > f.cx ? 'KEYCODE_DPAD_RIGHT' : 'KEYCODE_DPAD_LEFT', count };
}
function seekDownStep(xml) {
  const nodes = menuNodes(xml),
    focus = nodes.find((n) => n.focused === 'true' && n.bounds);
  if (!focus) return null;
  const f = focus.bounds;
  const below = [
    ...new Set(
      nodes
        .filter(
          (n) =>
            n.focusable === 'true' &&
            n.enabled !== 'false' &&
            n.bounds &&
            Math.abs(n.bounds.cx - f.cx) < 40 &&
            n.bounds.cy > f.cy + 20,
        )
        .map((n) => n.bounds.cy),
    ),
  ];
  return { key: 'KEYCODE_DPAD_DOWN', count: Math.min(5, Math.max(1, below.length)) };
}
module.exports = { menuNodes, navigationStep, seekDownStep };
