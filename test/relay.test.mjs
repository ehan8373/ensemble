// node test/relay.test.mjs
import assert from 'node:assert/strict';
import { Relay, similarity } from '../src/relay.mjs';

let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log('ok -', name); };

function make(cap = 12) {
  const sent = [], events = [];
  const r = new Relay({ ids: ['max', 'pro'], cap, sendTo: (id, text) => sent.push({ id, text }), onEvent: (e) => events.push(e) });
  return { r, sent, events };
}

t('delivers to the partner and counts the turn', () => {
  const { r, sent } = make();
  const reply = r.deliver('max', 'please research prices');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, 'pro');
  assert.match(sent[0].text, /please research prices/);
  assert.equal(r.turn, 1);
  assert.match(reply, /Delivered/);
});

t('cap holds the message and pauses; continue grants more turns and delivers it', () => {
  const { r, sent } = make(2);
  r.deliver('max', 'one alpha'); r.deliver('pro', 'two beta');
  const reply = r.deliver('max', 'three gamma');
  assert.match(reply, /turn limit/i);
  assert.equal(sent.length, 2);
  assert.ok(r.paused);
  r.resume();
  assert.equal(sent.length, 3);
  assert.equal(r.limit, 4);
  assert.ok(!r.paused);
});

t('no turn limit (12-15): runs past the cap, shows ∞, loops still pause, switching back gives a fresh cap', () => {
  const { r, sent, events } = make(2);
  r.setNoLimit(true);
  const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'];
  let reply = '';
  for (let i = 0; i < 8; i++) reply = r.deliver(i % 2 ? 'pro' : 'max', `step ${i} ${words[i]} result in file ${words[(i + 3) % 8]}.md`);
  assert.equal(sent.length, 8, 'all 8 delivered with cap 2');
  assert.ok(!r.paused);
  assert.match(reply, /relay turn 8\/∞/);
  assert.equal(events.filter((e) => e.type === 'relayed').at(-1).limit, '∞');
  assert.equal(r.state().noLimit, true);
  r.reset();
  assert.equal(r.noLimit, true, 'a new task keeps the switch');
  for (let i = 0; i < 3; i++) r.deliver('max', 'please check the same thing again now');
  assert.ok(r.paused && /repeating/.test(r.pauseReason), 'loop detector still pauses');
  r.resume();
  r.setNoLimit(false);
  assert.ok(r.limit >= r.turn + 2, 'back ON: another cap from here, no instant pause');
  r.deliver('pro', 'new distinct message one'); r.deliver('max', 'another different message two');
  assert.match(r.deliver('pro', 'third unrelated message three'), /turn limit/i, 'cap works again');
});

t('pause holds, resume flushes', () => {
  const { r, sent } = make();
  r.pause();
  r.deliver('pro', 'result is in Research/a.md');
  assert.equal(sent.length, 0);
  assert.equal(r.state().held, 1);
  r.resume();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, 'max');
});

t('repeat detector pauses on 3 near-identical messages', () => {
  const { r, sent } = make();
  r.deliver('max', 'Can you check the file again please?');
  r.deliver('pro', 'Can you check the file again please');
  const reply = r.deliver('max', 'can you check the file again, please?');
  assert.ok(r.paused);
  assert.match(reply, /circles/);
  assert.equal(sent.length, 2);
});

t('different messages do not trigger the repeat detector', () => {
  const { r } = make();
  r.deliver('max', 'Find three competitor reels for the ark toy');
  r.deliver('pro', 'Done: saved to Research/ark-reels.md with 3 links');
  r.deliver('max', 'Now check prices on Etsy for the same toy');
  assert.ok(!r.paused);
});

t('redirect drops held messages and sends the note to the lead', () => {
  const { r, sent } = make();
  r.pause();
  r.deliver('pro', 'held one');
  r.redirect('max', 'Skip pricing, focus on hooks');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, 'max');
  assert.match(sent[0].text, /User redirect.*1 held/s);
  assert.ok(!r.paused);
});

t('stop drops held and stays paused; reset clears', () => {
  const { r } = make();
  r.deliver('max', 'x y z');
  r.pause(); r.deliver('pro', 'held');
  r.stop();
  assert.equal(r.state().held, 0);
  assert.ok(r.paused);
  r.reset();
  assert.equal(r.turn, 0);
  assert.ok(!r.paused);
});

t('restore brings back a saved counter (and lifts a reached cap)', () => {
  const { r, sent } = make(12);
  r.pause('x'); r.deliver('max', 'held one');
  r.restore({ turn: 7, limit: 12 });
  assert.deepEqual([r.turn, r.limit, r.paused, r.state().held], [7, 12, false, 0]);
  r.restore({ turn: 12, limit: 12 });
  assert.equal(r.limit, 24);
  r.deliver('max', 'goes through');
  assert.equal(sent.length, 1);
  assert.equal(r.turn, 13);
});

// --- N panels (Ensemble session 3) ---
function make3(cap = 12) {
  const sent = [], events = [];
  let lead = 'max';
  const names = { max: ['Max', 'Claude Max'], gemini: ['Gemini'], pro: ['Pro', 'Claude Pro'] };
  const r = new Relay({ ids: ['max', 'gemini', 'pro'], cap, lead: () => lead, names: (id) => names[id],
    sendTo: (id, text) => sent.push({ id, text }), onEvent: (e) => events.push(e) });
  return { r, sent, events, setLead: (x) => { lead = x; } };
}

t('3 panels: send_to by id, label or "Claude Pro"; reply hint names the sender', () => {
  const { r, sent } = make3();
  assert.match(r.deliver('max', 'job A', undefined, 'gemini'), /Delivered/);
  assert.match(r.deliver('max', 'job B', undefined, 'Claude Pro'), /Delivered/);
  assert.match(r.deliver('max', 'job C', undefined, 'Pro (helper)'), /Delivered/);
  assert.deepEqual(sent.map((s) => s.id), ['gemini', 'pro', 'pro']);
  assert.match(sent[0].text, /to: "max"/);
  assert.equal(r.turn, 3);
});

t('3 panels: helper default goes to the lead; lead with no name is refused (nothing counted)', () => {
  const { r, sent, setLead } = make3();
  r.deliver('pro', 'result in Research/x.md');
  assert.equal(sent[0].id, 'max');
  const reply = r.deliver('max', 'who gets this?');
  assert.match(reply, /^Not sent.*gemini.*pro/s);
  assert.equal(sent.length, 1);
  assert.equal(r.turn, 1);
  setLead('gemini');
  r.deliver('pro', 'to the new lead');
  assert.equal(sent[1].id, 'gemini');
  assert.equal(r.deliver('pro', 'to lead', undefined, 'lead') && sent[2].id, 'gemini');
});

t('3 panels: unknown name and self are refused', () => {
  const { r, sent } = make3();
  assert.match(r.deliver('max', 'x', undefined, 'bard'), /No panel called "bard"/);
  assert.match(r.deliver('max', 'x', undefined, 'max'), /That is you/);
  assert.equal(sent.length, 0);
});

t('3 panels: one turn cap across all panels', () => {
  const { r, sent } = make3(3);
  r.deliver('max', 'a1 one', undefined, 'gemini');
  r.deliver('gemini', 'b2 two');
  r.deliver('max', 'c3 three', undefined, 'pro');
  const reply = r.deliver('pro', 'd4 four');
  assert.match(reply, /turn limit/i);
  assert.ok(r.paused);
  assert.equal(sent.length, 3);
  r.resume();
  assert.equal(sent.length, 4);
  assert.equal(sent[3].id, 'max');
});

t('2 panels: name optional and still works', () => {
  const { r, sent } = make();
  r.deliver('max', 'hi', undefined, 'pro');
  r.deliver('pro', 'back');
  assert.deepEqual(sent.map((s) => s.id), ['pro', 'max']);
  assert.doesNotMatch(sent[0].text, /reply with send_to/);
});

t('similarity', () => {
  assert.equal(similarity('a b c', 'a b c'), 1);
  assert.ok(similarity('hello world', 'goodbye moon') < 0.2);
});

console.log(`\n${pass} passed`);
