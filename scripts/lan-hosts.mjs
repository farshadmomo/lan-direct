/** `lan-direct hosts`: edits ~/.lan-direct-hosts. A running browser proxy picks changes up live. */
import fs from 'node:fs';
import {
  USER_HOSTS, SHIPPED_HOSTS, lineRule, mergedRules, matchesLan, presetNames, readRules, toRule,
} from './lan-route.mjs';

/**
 * Edits the text of the user's file, leaving comments and other lines alone.
 * Returns { text, notes }. Pure, so nothing here can touch the real file in a test.
 */
export function editHosts(text, action, rules, base = readRules(SHIPPED_HOSTS)) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  let lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  const notes = [];
  const current = () => lines.map(lineRule).filter(Boolean);
  const effective = () => mergedRules('', { shipped: base, user: current() });
  const drop = (rule) => { lines = lines.filter((l) => lineRule(l) !== rule); };

  for (const rule of rules) {
    if (action === 'add') {
      drop(`!${rule}`);
      if (current().includes(rule) || rule === '@ir' || effective().includes(rule)) {
        notes.push(`${rule} is on the list`);
        continue;
      }
      const covered = !rule.startsWith('@') && matchesLan(rule.replace(/^\./, ''), effective());
      lines.push(rule);
      notes.push(`added ${rule}${covered ? ' (an existing rule already covered it)' : ''}`);
    } else {
      const had = current().includes(rule);
      drop(rule);
      // Shipped and country rules live in files we do not own, so switch them off with a "!" line.
      if (rule === '@ir' || effective().includes(rule)) {
        if (!current().includes(`!${rule}`)) lines.push(`!${rule}`);
        notes.push(`turned off ${rule}`);
      } else if (had) {
        notes.push(`removed ${rule}`);
      } else {
        const by = effective().find((r) => matchesLan(rule.replace(/^[.@]/, ''), [r]));
        notes.push(`${rule} is not a rule${by ? `, but ${by} covers it. Remove that instead` : ''}`);
      }
    }
  }
  return { text: lines.length ? lines.join(eol) + eol : '', notes };
}

export function changeHosts(action, inputs) {
  const rules = inputs.map(toRule);   // throws on anything malformed, before the file is touched
  const before = fs.existsSync(USER_HOSTS) ? fs.readFileSync(USER_HOSTS, 'utf8') : '';
  const { text, notes } = editHosts(before, action, rules);
  if (text !== before) fs.writeFileSync(USER_HOSTS, text);
  return notes;
}

export function hosts([action = 'list', ...inputs]) {
  if (action === 'list' && !inputs.length) {
    const mine = readRules(USER_HOSTS);
    console.log(`${mergedRules().length} rules in effect\n`);
    console.log(`yours (${USER_HOSTS}):`);
    console.log(mine.length ? mine.map((r) => `  ${r}`).join('\n') : '  none');
    console.log(`\nshipped (@ir):\n${readRules(SHIPPED_HOSTS).map((r) => `  ${r}`).join('\n')}`);
    console.log(`\ncountry lists you can add: ${presetNames().map((n) => `@${n}`).join(' ')}`);
    return 0;
  }
  if (!['add', 'remove'].includes(action) || !inputs.length) {
    console.error('usage: lan-direct hosts [list]\n       lan-direct hosts add|remove <host|@country> [...]');
    return 2;
  }
  try {
    changeHosts(action, inputs).forEach((n) => console.log(n));
    return 0;
  } catch (e) {
    console.error(`lan-direct: ${e.message}`);
    return 2;
  }
}
