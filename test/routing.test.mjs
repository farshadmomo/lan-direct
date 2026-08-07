/**
 * The routing predicate. This is the only logic in the project whose failure is silent -
 * a wrong answer produces no error and no log line, just traffic leaving on the wrong
 * physical network - so it gets the most direct coverage.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLoopback, matchesLan, useBind, routeOf } from '../scripts/lan-route.mjs';

const RULES = ['hoosha.com', '.ir'];
const bind = (h) => useBind(h, RULES);

test('a bare rule matches the host and anything under it', () => {
  assert.ok(bind('hoosha.com'), 'exact host');
  assert.ok(bind('api.hoosha.com'), 'subdomain');
  assert.ok(bind('a.b.c.hoosha.com'), 'deeply nested subdomain');
});

test('a bare rule stops at a label boundary', () => {
  // The one that matters: a naive endsWith() would send a lookalike domain out the ISP.
  assert.ok(!bind('evilhoosha.com'), 'longer label must not match');
  assert.ok(!bind('nothoosha.com'), 'longer label must not match');
  assert.ok(!bind('hoosha.com.evil.net'), 'lookalike parent domain must not match');
  assert.ok(!bind('hoosha.co'), 'shorter TLD must not match');
  assert.ok(!bind('hoosha.company'), 'longer TLD must not match');
});

test('a leading-dot rule covers the suffix and the bare name', () => {
  assert.ok(bind('divar.ir'), 'subdomain of the suffix');
  assert.ok(bind('a.b.ir'), 'nested subdomain of the suffix');
  assert.ok(bind('ir'), 'the bare suffix itself');
  assert.ok(!bind('notir'), 'must not match mid-label');
  assert.ok(!bind('x.ir.evil.com'), 'must not match mid-host');
});

test('matching is case-insensitive', () => {
  assert.ok(bind('API.HOOSHA.COM'));
  assert.ok(bind('DIVAR.IR'));
  assert.ok(matchesLan('Hoosha.Com', ['HOOSHA.COM'.toLowerCase()]));
});

test('unlisted hosts are left for the tunnel', () => {
  assert.ok(!bind('youtube.com'));
  assert.ok(!bind('github.com'));
  // The row that keeps the agent alive: this one 403s over the ISP.
  assert.ok(!bind('api.anthropic.com'));
});

test('loopback is never bound, with or without rules', () => {
  for (const h of ['127.0.0.1', '127.5.5.5', 'localhost', '::1', '0.0.0.0', '', undefined, null]) {
    assert.ok(isLoopback(h), `${h} should read as loopback`);
    assert.ok(!useBind(h, RULES), `${h} must not bind when rules are set`);
    assert.ok(!useBind(h, []), `${h} must not bind in bind-everything mode`);
  }
});

test('a non-loopback host that merely starts with 12 is not loopback', () => {
  // Guards against a /^127/ style regex without the dot.
  assert.ok(!isLoopback('127001.example.com'));
  assert.ok(!isLoopback('1270.0.0.1'));
});

test('an empty rule set binds everything except loopback', () => {
  assert.ok(useBind('example.com', []));
  assert.ok(useBind('api.anthropic.com', []));
  assert.ok(!useBind('127.0.0.1', []));
});

test('routeOf names the three outcomes', () => {
  assert.equal(routeOf('hoosha.com', RULES), 'lan');
  assert.equal(routeOf('youtube.com', RULES), 'vpn');
  assert.equal(routeOf('127.0.0.1', RULES), 'local');
  assert.equal(routeOf('anything.com', []), 'lan', 'no rules means bind');
});
