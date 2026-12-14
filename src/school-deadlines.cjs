const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { STATE, load } = require('./storage.cjs');

const snapshotFile = path.join(STATE, 'school-deadlines.json');
const day = 86400000;
const schoolZone = 'America/New_York';
const localDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: schoolZone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const dateLabel = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'long',
  day: 'numeric',
});
const text = (value, max) =>
  typeof value === 'string' &&
  value.trim() &&
  value.trim().length <= max &&
  !/[\x00-\x1f\x7f]/.test(value)
    ? value.trim()
    : null;

function isDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const date = new Date(value);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

function sourceLink(value) {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    ![
      ...(process.env.STELLA_SCHOOL_HOST ? [process.env.STELLA_SCHOOL_HOST] : []),
      'docs.google.com',
      'drive.google.com',
    ].includes(url.hostname)
  ) {
    throw Error('Use an HTTPS Blackboard or Google course source link.');
  }
  return url.href;
}

function validate(snapshot, now = Date.now()) {
  if (
    !snapshot ||
    !Number.isFinite(Date.parse(snapshot.checkedAt)) ||
    Date.parse(snapshot.checkedAt) > now + 60000 ||
    !Array.isArray(snapshot.courses) ||
    !snapshot.courses.length ||
    snapshot.courses.length > 100 ||
    !Array.isArray(snapshot.deadlines) ||
    snapshot.deadlines.length > 1000
  ) {
    throw Error('Provide a valid review timestamp, course coverage, and deadline list.');
  }
  const courses = snapshot.courses.map((item) => {
    const course = text(item?.course, 100);
    const note = text(item?.note, 250);
    if (!course || typeof item.complete !== 'boolean' || (!item.complete && !note)) {
      throw Error('Every reviewed course needs a coverage status. Explain incomplete coverage.');
    }
    return { course, complete: item.complete, ...(note ? { note } : {}) };
  });
  const courseNames = new Set(courses.map((item) => item.course));
  if (courseNames.size !== courses.length) throw Error('Duplicate course coverage.');
  const deadlines = snapshot.deadlines.map((item) => {
    const title = text(item?.title, 240);
    const timing = text(item?.timing, 120);
    if (
      !title ||
      !courseNames.has(item.course) ||
      !isDate(item.date) ||
      !timing ||
      !text(item.url, 1600)
    )
      throw Error('A deadline is missing a course, title, date, timing or source.');
    return { course: item.course, title, date: item.date, timing, url: sourceLink(item.url) };
  });
  return { checkedAt: new Date(snapshot.checkedAt).toISOString(), courses, deadlines };
}

function save(snapshot, file = snapshotFile) {
  const data = validate(snapshot);
  const previous = load(file, null);
  if (previous && Date.parse(previous.checkedAt) >= Date.parse(data.checkedAt)) {
    throw Error('This review is older than or equal to the saved review.');
  }
  if (
    previous?.courses?.some(
      (old) =>
        old.complete && data.courses.some((next) => next.course === old.course && !next.complete),
    )
  ) {
    throw Error(
      'This review could not fully check a previously reviewed course. The saved review was preserved.',
    );
  }
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    try {
      fs.unlinkSync(temporary);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  return {
    courses: data.courses.length,
    deadlines: data.deadlines.length,
    checkedAt: data.checkedAt,
  };
}

function read({ days = 14, now = Date.now(), file = snapshotFile } = {}) {
  if (!Number.isInteger(days) || days < 1 || days > 14)
    throw Error('Choose a deadline window of 1 to 14 days.');
  const result = { kind: 'answer', readOnly: true, topic: 'school', results: [], sources: [] };
  const snapshot = load(file, null);
  if (!snapshot) return { ...result, reply: 'There’s no Blackboard deadline review saved yet.' };
  const { checkedAt, courses, deadlines } = validate(snapshot, now);
  const start = localDate.format(now);
  const end = new Date(Date.parse(start) + days * day).toISOString().slice(0, 10);
  const upcoming = deadlines
    .filter((item) => item.date >= start && item.date < end)
    .sort((a, b) => a.date.localeCompare(b.date));
  const lastChecked = dateLabel.format(new Date(localDate.format(new Date(checkedAt))));
  const coverage = courses.filter((item) => !item.complete).map((item) => item.course);
  const details = [
    'Blackboard last checked ' + lastChecked + '.',
    ...(now - Date.parse(checkedAt) >= 7 * day ? ['This review is at least a week old.'] : []),
    ...(coverage.length
      ? ['Some sources could not be checked for ' + coverage.join(', ') + '.']
      : []),
    ...(upcoming.length
      ? upcoming.map(
          (item) =>
            dateLabel.format(new Date(item.date)) +
            ', ' +
            item.course +
            ': ' +
            item.title +
            ' (' +
            item.timing +
            ').',
        )
      : ['The saved review shows no deadlines in this window.']),
  ];
  return {
    ...result,
    checkedAt,
    upcoming,
    reply: details.join('\n'),
    sources: [
      ...new Map(
        upcoming.map((item) => [
          item.url,
          { url: item.url, title: item.course + ' — ' + item.title },
        ]),
      ).values(),
    ],
  };
}

function requestDays(question) {
  const value = question.toLowerCase().replace(/[’']/g, '');
  if (
    !/^(?:(?:hey\s+)?stella[,. ]+)?(?:whats due|what (?:is|do i have) due|(?:show|tell|read)(?: me)? (?:my )?(?:upcoming )?(?:school |blackboard )?(?:deadlines|assignments)|(?:what are )?my (?:upcoming )?(?:school |blackboard )?(?:deadlines|assignments))(?=$|[ ?.,])/.test(
      value.trim(),
    )
  )
    return null;
  if (/\b(?:today)\b/.test(value)) return 1;
  if (/\b(?:next|coming)\s+(?:7|seven)\s+days\b/.test(value)) return 7;
  return 14;
}

if (require.main === module) {
  try {
    if (process.argv[2] !== 'import')
      throw Error('Use school-deadlines.cjs import with review JSON on standard input.');
    console.log(JSON.stringify(save(JSON.parse(fs.readFileSync(0, 'utf8')))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { read, save, requestDays };
