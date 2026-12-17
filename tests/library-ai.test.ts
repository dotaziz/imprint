import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import type { LearningAgentProvider, LearningAgentRequest } from '../server/learning-provider.js';
import { LibraryAIError, LibraryAIService, libraryAISchemas, selectGeneratedItems } from '../server/library-ai.js';
import { locateQuote, quoteInText, quoteKey } from '../server/quote.js';
import { jsonSchema, structuredInput } from '../server/structured-call.js';

const section = `Retrieval practice strengthens memory. Recalling a fact from memory, rather than rereading it, makes the fact easier to recall later.
Spaced prac-
tice means returning to material after some forgetting has set in. The effort of retrieval makes learning stronger and more durable.`;
const photo = 'data:image/png;base64,iVBORw0KGgo=';

type Call = { kind: 'generate' | 'run'; instructions: string; payload: unknown; schema: Record<string, unknown>; images: string[] };
function fakeProvider(reply: (call: Call) => unknown) {
  const calls: Call[] = [];
  const provider: LearningAgentProvider = { model: 'fixture', compact: async input => input,
    generate: async <T>(instructions: string, payload: unknown, schema: Record<string, unknown>) => {
      const call: Call = { kind: 'generate', instructions, payload, schema, images: [] }; calls.push(call); return structuredClone(reply(call)) as T;
    },
    run: async (request: LearningAgentRequest) => {
      const content = (request.input[0] as { content: { type: string; text?: string; image_url?: string }[] }).content;
      const call: Call = { kind: 'run', instructions: request.instructions, payload: JSON.parse(content[0].text!), schema: request.outputSchema!, images: content.slice(1).map(c => c.image_url!) };
      assert.deepEqual(request.tools, []); assert.equal(request.ephemeral, true);
      calls.push(call); return { output: [], text: JSON.stringify(reply(call)), inputTokens: 1 };
    } };
  return { ai: new LibraryAIService({ provider }), calls };
}

const item = (overrides: Record<string, unknown> = {}) => ({
  conceptTitle: 'Retrieval practice', existingConceptId: null, typeKey: null, typeName: null, importance: 3, association: false, form: 'explain',
  phrasings: ['Why does recalling a fact strengthen memory?', 'How does retrieval make later recall easier?'],
  reference: 'Retrieving a fact makes it easier to recall later.', sourceQuote: 'Recalling a fact from memory, rather than rereading it, makes the fact easier to recall later.',
  selfContained: true, ...overrides,
});
const generationInput = { courseGoal: 'Study better', sectionText: section, existingConcepts: [{ id: 'c1', title: 'Spacing' }], typeRegistry: [{ typeKey: 'mechanism', name: 'Mechanism' }], maxConcepts: 4 };

function strictObjects(schema: unknown, path = '$'): string[] {
  if (Array.isArray(schema)) return schema.flatMap((s, i) => strictObjects(s, `${path}[${i}]`));
  if (!schema || typeof schema !== 'object') return [];
  const node = schema as Record<string, unknown>;
  const problems = Object.entries(node).flatMap(([key, child]) => strictObjects(child, `${path}.${key}`));
  if (node.type === 'object') {
    const keys = Object.keys(node.properties as object ?? {});
    if (node.additionalProperties !== false) problems.push(`${path} allows extra properties`);
    if (JSON.stringify([...(node.required as string[] ?? [])].sort()) !== JSON.stringify([...keys].sort())) problems.push(`${path} has optional properties`);
  }
  if ('default' in node) problems.push(`${path} has a default`);
  return problems;
}

test('model schemas are strict, fully required JSON schemas', () => {
  for (const [name, schema] of Object.entries(libraryAISchemas)) assert.deepEqual(strictObjects(jsonSchema(schema)), [], name);
});

test('quote normalisation folds whitespace, line-break hyphenation, ligatures, quotes, dashes and case', () => {
  assert.equal(quoteKey('  Spaced prac-\n  tice\u00ad works\t\tﬁne  '), 'spaced practice works fine');
  assert.equal(quoteKey('well-\nKnown'), 'well known');
  assert.equal(quoteKey('“Effortful”  recall — it’s Well-known'), '"effortful" recall it\'s wellknown');
  assert.ok(quoteInText('spaced practice means returning to material', section));
  assert.ok(quoteInText('Recalling a fact\nfrom memory,   rather than rereading it', section));
  assert.ok(!quoteInText('Recalling a fact from memory makes it easier', section));
  assert.ok(!quoteInText('memory', section));
  assert.ok(!quoteInText('   ', section));
});

test('quote locator returns the page the quote starts on, including quotes across page breaks', () => {
  const pages = [{ page: 9, text: 'Interleaving mixes problem types.\nIt feels harder.' }, { page: 10, text: 'Retrieval practice strengthens memory. Recalling a fact' }, { page: 11, text: 'from memory makes it easier to recall. Spaced prac-' }, { page: 13, text: '' }, { page: 14, text: 'tice needs forgetting first.' }];
  assert.equal(locateQuote('Retrieval practice strengthens memory.', pages), 10);
  assert.equal(locateQuote('Recalling a fact from memory makes it easier', pages), 10);
  assert.equal(locateQuote('makes it easier to recall', pages), 11);
  assert.equal(locateQuote('Spaced practice needs forgetting first', pages), 11);
  assert.equal(locateQuote('it feels   HARDER', pages), 9);
  assert.equal(locateQuote('tice needs forgetting', pages), 14);
  assert.equal(locateQuote('Massed practice feels productive', pages), null);
  assert.equal(locateQuote('it', pages), null);
  assert.equal(locateQuote('Retrieval practice strengthens memory.', []), null);
});

test('structured input keeps the payload as text and attaches high-detail images', () => {
  assert.deepEqual(structuredInput({ a: 1 }, [photo]), [{ role: 'user', content: [{ type: 'input_text', text: '{"a":1}' }, { type: 'input_image', image_url: photo, detail: 'high' }] }]);
});

test('generation keeps grounded, self-contained items and drops the rest', async () => {
  const { ai, calls } = fakeProvider(() => ({ items: [
    item({ typeKey: 'mechanism' }),
    item({ conceptTitle: 'Spacing again', existingConceptId: 'c1', form: 'define', importance: 2, sourceQuote: 'Spaced practice means returning to material after some forgetting has set in.', phrasings: ['Define spaced practice.', 'What is spaced practice?'], reference: 'Returning to material after some forgetting.' }),
    item({ conceptTitle: 'Invented', sourceQuote: 'Sleep consolidates memories overnight.' }),
    item({ conceptTitle: 'Leaky', phrasings: ['What does this section say about retrieval?', 'Explain the idea.'] }),
    item({ conceptTitle: 'Author', phrasings: ['What does the author claim?', 'Summarise the claim.'] }),
    item({ conceptTitle: 'Figure', phrasings: ['What does Figure 3 show?', 'Describe the graph.'] }),
    item({ conceptTitle: 'Unchecked', selfContained: false }),
    item({ conceptTitle: 'One phrasing', phrasings: ['Only one?'] }),
    item({ conceptTitle: 'Bad type', typeKey: 'Not A Key' }),
    item({ conceptTitle: 'Ghost concept', existingConceptId: 'nope', importance: 1 }),
    { garbage: true },
  ] }));
  const items = await ai.generateItems(generationInput);
  assert.equal(calls.length, 1); assert.equal(calls[0].kind, 'generate');
  assert.match(calls[0].instructions, /verbatim|copied exactly/); assert.match(calls[0].instructions, /front matter/); assert.match(calls[0].instructions, /End-of-chapter/);
  assert.deepEqual((calls[0].payload as { maxConcepts: number }).maxConcepts, 4);
  assert.ok((calls[0].schema.properties as { items: unknown }).items);
  assert.deepEqual(items.map(i => i.conceptTitle), ['Retrieval practice', 'Spacing', 'Ghost concept']);
  assert.equal(items[0].typeKey, 'mechanism'); assert.equal(items[0].existingConceptId, undefined); assert.equal(items[0].selfContained, true);
  assert.equal(items[1].existingConceptId, 'c1');
  assert.equal(items[2].existingConceptId, undefined);
});

test('generation enforces the density cap by importance and caps items per concept', async () => {
  const many = Array.from({ length: 12 }, (_, i) => item({ conceptTitle: `Concept ${i}`, importance: i % 3 + 1 }));
  const repeated = Array.from({ length: 5 }, () => item({ conceptTitle: 'Concept 2' }));
  const { ai, calls } = fakeProvider(() => ({ items: [...many, ...repeated] }));
  const capped = await ai.generateItems({ ...generationInput, maxConcepts: 20 });
  assert.equal((calls[0].payload as { maxConcepts: number }).maxConcepts, 8);
  assert.equal(new Set(capped.map(i => i.conceptTitle)).size, 8);
  assert.ok(capped.slice(0, 4).every(i => i.importance === 3));
  assert.equal(capped.filter(i => i.conceptTitle === 'Concept 2').length, 3);
  const three = await ai.generateItems({ ...generationInput, maxConcepts: 3 });
  assert.equal(new Set(three.map(i => i.conceptTitle)).size, 3);
  assert.ok(three.every(i => i.importance === 3));
  assert.deepEqual(await ai.generateItems({ ...generationInput, maxConcepts: 0 }), []);
  assert.deepEqual(await ai.generateItems({ ...generationInput, sectionText: '  ' }), []);
  assert.equal(calls.length, 2);
});

test('generation with page images uses a structured run with the strict schema', async () => {
  const { ai, calls } = fakeProvider(() => ({ items: [item()] }));
  assert.equal((await ai.generateItems({ ...generationInput, pageImages: [photo] })).length, 1);
  assert.equal(calls[0].kind, 'run'); assert.deepEqual(calls[0].images, [photo]);
  assert.deepEqual(calls[0].schema, jsonSchema(libraryAISchemas.generation));
  await assert.rejects(ai.generateItems({ ...generationInput, pageImages: ['https://example.com/a.png'] }), (e: LibraryAIError) => e.status === 400);
});

const grade = (attemptId: string, overrides: Record<string, unknown> = {}) => ({ attemptId, evidence: 'readable', grade: 'partial', missing: ['later recall is easier'], oneFix: 'Say what happens to later recall.', bloomLevel: 'remember', nextLevel: 'Explain why effort helps.', restudyQuote: 'makes the fact easier to recall later', ...overrides });
const gradeItem = (attemptId: string, extra: Record<string, unknown> = {}) => ({ attemptId, prompt: 'Why does recall help?', reference: 'It makes later recall easier.', sourceQuote: 'Recalling a fact from memory, rather than rereading it, makes the fact easier to recall later.', ...extra });

test('typed answers are graded in one call; photos one call each with the photo rules', async () => {
  const { ai, calls } = fakeProvider(call => ({ results: (call.payload as { items: { attemptId: string }[] }).items.map(i =>
    i.attemptId === 'b' ? grade('b', { grade: 'right', missing: ['ignored'] }) : i.attemptId === 'p2' ? grade('p2', { evidence: 'unreadable', grade: 'wrong', missing: ['x'] }) : grade(i.attemptId)) }));
  const results = await ai.gradeBatch({ items: [gradeItem('a', { answerText: 'It helps' }), gradeItem('b', { answerText: 'Later recall is easier' }), gradeItem('p1', { images: [photo] }), gradeItem('p2', { images: [photo, photo] }), gradeItem('c', { answerText: '', argument: 'I said the same thing' })] });
  assert.deepEqual(calls.map(c => [c.kind, c.images.length]), [['generate', 0], ['run', 1], ['run', 2]]);
  assert.deepEqual((calls[0].payload as { items: { attemptId: string }[] }).items.map(i => i.attemptId), ['a', 'b', 'c']);
  assert.equal((calls[0].payload as { items: { argument: string | null }[] }).items[2].argument, 'I said the same thing');
  assert.match(calls[0].instructions, /meaning, not wording/); assert.match(calls[0].instructions, /effort and strategy/); assert.doesNotMatch(calls[0].instructions, /Several photos/);
  assert.match(calls[1].instructions, /Several photos/);
  assert.deepEqual(results.a, { evidence: 'readable', grade: 'partial', missing: ['later recall is easier'], oneFix: 'Say what happens to later recall.', bloomLevel: 'remember', nextLevel: 'Explain why effort helps.', restudyQuote: 'makes the fact easier to recall later' });
  assert.equal(results.b.grade, 'right'); assert.deepEqual(results.b.missing, []); assert.equal(results.b.restudyQuote, '');
  assert.equal(results.p2.evidence, 'unreadable'); assert.equal(results.p2.grade, null); assert.deepEqual(results.p2.missing, []);
  assert.deepEqual(Object.keys(results).sort(), ['a', 'b', 'c', 'p1', 'p2']);
  assert.deepEqual(await ai.gradeBatch({ items: [] }), {});
});

test('grading falls back to the source quote and rejects incomplete replies', async () => {
  let reply: unknown = { results: [grade('a', { restudyQuote: 'an invented passage that is not in the source' })] };
  const { ai } = fakeProvider(() => reply);
  assert.equal((await ai.gradeBatch({ items: [gradeItem('a', { answerText: 'x' })] })).a.restudyQuote, gradeItem('a').sourceQuote);
  await assert.rejects(ai.gradeBatch({ items: [gradeItem('a', { answerText: 'x' }), gradeItem('b', { answerText: 'y' })] }), (e: LibraryAIError) => e.status === 502);
  reply = { results: [grade('a', { grade: null })] };
  await assert.rejects(ai.gradeBatch({ items: [gradeItem('a', { answerText: 'x' })] }), (e: LibraryAIError) => e.status === 502);
  reply = { results: [grade('a', { grade: 'excellent' })] };
  await assert.rejects(ai.gradeBatch({ items: [gradeItem('a', { answerText: 'x' })] }), z.ZodError);
});

test('free recall, weekly question, paragraph comment and summary sheet', async () => {
  let readable = true;
  const { ai, calls } = fakeProvider(call => call.instructions.includes('without looking') ? { readable, remembered: ['retrieval'], forgotten: ['spacing'] }
    : call.instructions.includes('cuts across') ? { question: 'How do retrieval and spacing work together?' }
    : call.instructions.includes('weekly question') ? { readable, comment: 'Accurate on retrieval; add why forgetting helps.' }
    : { readable, missingLinks: ['Spacing is not linked to retrieval effort.'] });
  assert.deepEqual(await ai.compareFreeRecall({ sectionText: section, answerText: 'Recall helps' }), { remembered: ['retrieval'], forgotten: ['spacing'] });
  assert.equal(await ai.weeklyQuestion({ concepts: ['Retrieval', 'Spacing'] }), 'How do retrieval and spacing work together?');
  assert.equal(await ai.commentParagraph({ question: 'q', answer: 'a', sourceText: section }), 'Accurate on retrieval; add why forgetting helps.');
  assert.deepEqual(await ai.reviewSummarySheet({ concepts: ['Retrieval', 'Spacing'], images: [photo] }), ['Spacing is not linked to retrieval effort.']);
  assert.match(calls[3].instructions, /Never draft, complete or redraw the sheet/);
  assert.equal(calls[3].kind, 'run');
  readable = false;
  await assert.rejects(ai.compareFreeRecall({ sectionText: section, images: [photo] }), (e: LibraryAIError) => e.status === 422);
  await assert.rejects(ai.reviewSummarySheet({ concepts: ['Retrieval'], images: [photo] }), (e: LibraryAIError) => e.status === 422);
  await assert.rejects(ai.commentParagraph({ question: 'q', answer: '', sourceText: section, images: [photo] }), (e: LibraryAIError) => e.status === 422);
});

test('every call fails clearly without a connected provider', async () => {
  const ai = new LibraryAIService({ provider: null });
  await assert.rejects(ai.weeklyQuestion({ concepts: ['a'] }), (e: LibraryAIError) => e.status === 503);
  await assert.rejects(ai.gradeBatch({ items: [gradeItem('a', { answerText: 'x' })] }), (e: LibraryAIError) => e.status === 503);
});

test('organize keeps only known places and unsorted resources, the new one first', async () => {
  const input = {
    resource: { id: 'new', title: 'Dice', filename: 'dice.pdf', text: 'Probability of rolling a six.' },
    unsorted: [{ id: 'other', title: 'Chance', filename: 'chance.md', excerpt: 'Odds and events.' }],
    areas: [{ id: 'area', title: 'Mathematics', workspaces: [{ id: 'ws', title: 'Algebra', resources: ['Linear Algebra'] }] }],
  };
  const reply = (overrides: Record<string, unknown>) => ({ fits: true, documentIds: ['new', 'other', 'placed', 'new'], workspaceId: null, areaId: null, newArea: null, newWorkspace: null, reason: 'These two books both cover probability.', ...overrides });
  const suggest = async (overrides: Record<string, unknown>) => {
    const { ai, calls } = fakeProvider(() => reply(overrides));
    const suggestion = await ai.organize(input);
    assert.deepEqual(calls[0].payload, input);
    return suggestion;
  };
  assert.deepEqual(await suggest({ workspaceId: 'ws' }), { documentIds: ['new', 'other'], target: { workspaceId: 'ws' }, reason: 'These two books both cover probability.' });
  assert.deepEqual((await suggest({ areaId: 'area', newWorkspace: { title: 'Probability', goal: null } }))?.target, { areaId: 'area', workspace: { title: 'Probability' } });
  assert.deepEqual((await suggest({ newArea: { title: 'Statistics' }, newWorkspace: { title: 'Probability', goal: 'Reason about chance' } }))?.target,
    { area: { title: 'Statistics' }, workspace: { title: 'Probability', goal: 'Reason about chance' } });
  assert.equal(await suggest({ workspaceId: 'unknown' }), null);
  assert.equal(await suggest({ areaId: 'unknown', newWorkspace: { title: 'Probability', goal: null } }), null);
  assert.equal(await suggest({ fits: false, workspaceId: 'ws' }), null);
});

test('a learning keeps only quote-checked points on the page each quote starts, normalised tags, and items from the same call', async () => {
  const pages = [{ page: 4, text: section.split('\n')[0] }, { page: 5, text: section.split('\n').slice(1).join('\n') }];
  const { ai, calls } = fakeProvider(() => ({
    learning: { title: 'Recalling beats rereading', summary: 'Retrieval strengthens memory.', tags: [' Memory ', 'memory', 'Study Habits', 'extra'],
      points: [
        { text: 'Recall strengthens memory.', quote: 'Recalling a fact from memory, rather than rereading it, makes the fact easier to recall later.', page: 9 },
        { text: 'Spacing allows forgetting.', quote: 'Spaced practice means returning to material after some forgetting has set in.', page: 4 },
        { text: 'Invented.', quote: 'Cramming is the best strategy for exams.', page: 4 },
      ] },
    items: [item(), item({ sourceQuote: 'Not in the pages.' })],
  }));
  const result = await ai.extractLearning({ pages, annotations: [{ page: 4, kind: 'highlight', quote: 'Retrieval practice' }], existingTags: ['memory'], existingConcepts: [], typeRegistry: [], maxConcepts: 2 });
  assert.equal(calls.length, 1);
  assert.deepEqual((calls[0].payload as { existingTags: string[] }).existingTags, ['memory']);
  assert.deepEqual(result.learning?.points.map(p => p.page), [4, 5]);
  assert.deepEqual(result.learning?.tags, ['memory', 'study habits', 'extra']);
  assert.equal(result.items.length, 1);
  assert.deepEqual(strictObjects(jsonSchema(libraryAISchemas.learning)), []);

  const { ai: frontMatter } = fakeProvider(() => ({ learning: null, items: [] }));
  assert.equal((await frontMatter.extractLearning({ pages, annotations: [], existingTags: [], existingConcepts: [], typeRegistry: [], maxConcepts: 0 })).learning, null);
});

test('a link item must be a relate or compare item quoted from one of the two ideas', async () => {
  const ideas: [{ title: string; sourceText: string }, { title: string; sourceText: string }] = [
    { title: 'Retrieval', sourceText: 'Retrieval practice strengthens memory.' }, { title: 'Spacing', sourceText: 'Spaced practice means returning to material after some forgetting has set in.' }];
  const relate = item({ form: 'relate', sourceQuote: 'Spaced practice means returning to material after some forgetting has set in.' });
  assert.equal((await fakeProvider(() => ({ items: [relate] })).ai.generateLinkItem({ ideas }))?.quotedIdea, 1);
  assert.equal(await fakeProvider(() => ({ items: [{ ...relate, form: 'define' }] })).ai.generateLinkItem({ ideas }), null);
  assert.equal(await fakeProvider(() => ({ items: [{ ...relate, sourceQuote: 'Something else entirely, not quoted.' }] })).ai.generateLinkItem({ ideas }), null);
});

test('schemas sent to a model carry no tuples, which Claude Code rejects, and keep their lengths', () => {
  for (const [name, schema] of Object.entries(libraryAISchemas)) assert.doesNotMatch(JSON.stringify(jsonSchema(schema)), /prefixItems/, name);
  assert.deepEqual(jsonSchema(z.object({ at: z.tuple([z.number(), z.number()]) })).properties, { at: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } });
});

test('items or references that lean on the book are dropped; ordinary uses of the same words are kept', async () => {
  const leaning = ['According to the text, what is retrieval practice?', 'What does the book say about recall?', 'In chapter 3, what strengthens memory?', 'As the authors argue, why does recall help?', 'What does the passage claim about recall?', 'In the example above, why is recall easier?'];
  const { ai } = fakeProvider(() => ({ items: [
    ...leaning.map((p, i) => item({ conceptTitle: `Leaning ${i}`, phrasings: [p, 'Why does recall help later?'] })),
    item({ conceptTitle: 'Leaning reference', reference: 'As the text explains, retrieval makes later recall easier.' }),
    item({ conceptTitle: 'Book value', phrasings: ['Why is recalling a fact more useful than rereading its book value?', 'What makes later recall easier?'] }),
  ] }));
  assert.deepEqual((await ai.generateItems({ ...generationInput, maxConcepts: 8 })).map(i => i.conceptTitle), ['Book value']);
});

test('fill-in-the-blank items keep only phrasings whose blank is the term the reference names', async () => {
  const cloze = (conceptTitle: string, reference: string, phrasings: string[]) => item({ conceptTitle, form: 'cloze', reference, phrasings: phrasings.length > 1 ? phrasings : [...phrasings, ...phrasings] });
  const { ai } = fakeProvider(() => ({ items: [
    cloze('Good', 'retrieval', ['Practising ____ strengthens memory.', 'Memory grows stronger through ____ practice.']),
    cloze('Partly good', 'retrieval', ['Practising ____ strengthens memory.', 'Recalling facts is called retrieval.']),
    cloze('Function word', 'the', ['Recalling ____ fact makes it easier to recall.']),
    cloze('Given away', 'retrieval', ['____ practice, also called retrieval, strengthens memory.']),
    cloze('Two blanks', 'retrieval', ['____ practice strengthens ____.']),
    cloze('Long answer', 'recalling a fact from memory rather than rereading', ['____ makes later recall easier.']),
  ] }));
  const items = await ai.generateItems({ ...generationInput, maxConcepts: 8 });
  assert.deepEqual(items.map(i => [i.conceptTitle, i.phrasings.length]), [['Good', 2], ['Partly good', 1]]);
});

test('when the pages give a reason, a why question is kept, or asked for once when missing', async () => {
  const pages = [{ page: 1, text: section }];
  const learning = { title: 'Recall', summary: 'Retrieval strengthens memory.', tags: [], points: [] };
  const why = item({ conceptTitle: 'Retrieval practice', asksWhy: true, phrasings: ['Why does effortful retrieval make learning last?', 'What makes retrieval strengthen learning?'], sourceQuote: 'The effort of retrieval makes learning stronger and more durable.' });
  const input = { workspaceGoal: 'Pass the exam', pages, annotations: [], existingTags: [], existingConcepts: [], typeRegistry: [], maxConcepts: 1 };
  const plain = [item(), item({ phrasings: ['What does recalling a fact do?', 'What happens after recalling a fact?'] }), item({ phrasings: ['What does retrieval strengthen?', 'Which faculty does retrieval improve?'] })];

  const kept = fakeProvider(() => ({ learning, reasonInSource: true, items: [...plain, why] }));
  assert.ok((await kept.ai.extractLearning(input)).items.some(i => i.phrasings[0] === why.phrasings[0]));
  assert.equal(kept.calls.length, 1);

  const asked = fakeProvider(call => 'concepts' in (call.payload as object) ? { items: [why] } : { learning, reasonInSource: true, items: plain });
  const result = await asked.ai.extractLearning(input);
  assert.equal(asked.calls.length, 2);
  assert.deepEqual((asked.calls[1].payload as { concepts: string[]; workspaceGoal: string }).concepts, ['Retrieval practice']);
  assert.equal(result.items.length, 3);
  assert.equal(result.items.at(-1)?.phrasings[0], why.phrasings[0]);

  const none = fakeProvider(() => ({ learning, reasonInSource: false, items: plain }));
  await none.ai.extractLearning(input);
  assert.equal(none.calls.length, 1);
});

test('grading says whether a partial answer misses a core piece, and asks for the term and the first wrong step', async () => {
  const { ai, calls } = fakeProvider(call => ({ results: (call.payload as { items: { attemptId: string }[] }).items.map(i =>
    i.attemptId === 'term' ? grade('term', { coreMissing: true }) : i.attemptId === 'detail' ? grade('detail', { coreMissing: false }) : grade(i.attemptId, { grade: i.attemptId, coreMissing: i.attemptId === 'right' })) }));
  const results = await ai.gradeBatch({ items: ['term', 'detail', 'right', 'wrong'].map(id => gradeItem(id, { answerText: 'x' })) });
  assert.deepEqual(Object.fromEntries(Object.entries(results).map(([id, r]) => [id, r.coreMissing])), { term: true, detail: false, right: false, wrong: true });
  assert.match(calls[0].instructions, /meaning was right and gives the term/);
  assert.match(calls[0].instructions, /first wrong step/);
  assert.ok((calls[0].schema.properties as { results: { items: { required: string[] } } }).results.items.required.includes('coreMissing'));
  assert.ok((calls[0].schema.properties as { results: { items: { required: string[] } } }).results.items.required.includes('groundingStatus'));
  assert.match(calls[0].instructions, /you judge work the learner has already committed/); assert.match(calls[0].instructions, /do not search the web/);
  const unsupported = await fakeProvider(() => ({ results: [{ ...grade('x', { coreMissing: false }), groundingStatus: 'insufficient_source' }] })).ai.gradeBatch({ items: [gradeItem('x', { answerText: 'x' })] });
  assert.equal(unsupported.x.groundingStatus, 'insufficient_source');
});

test('question writing carries the learning mode, memorise when unset, and keeps both kinds of question in either mode', async () => {
  const { ai, calls } = fakeProvider(call => call.instructions.includes('just read') ? { learning: null, reasonInSource: false, items: [] } : { items: [] });
  const learning = { pages: [{ page: 1, text: section }], annotations: [], existingTags: [], existingConcepts: [], typeRegistry: [], maxConcepts: 1 };
  await ai.generateItems(generationInput);
  await ai.generateItems({ ...generationInput, learningMode: 'understand' });
  await ai.extractLearning(learning);
  await ai.extractLearning({ ...learning, learningMode: 'understand' });
  assert.deepEqual(calls.map(call => (call.payload as { learningMode: string }).learningMode), ['memorise', 'understand', 'memorise', 'understand']);
  for (const call of calls) {
    assert.match(call.instructions, /In both modes write both kinds of item/);
    assert.match(call.instructions, /understand \(rebuild from key ideas\): keep the smallest set of concepts/);
    assert.match(call.instructions, /decides which ideas you keep and which questions come first, never which kinds of question exist/);
  }
});

test('every generation call carries the workspace goal and ranks by it', async () => {
  const { ai, calls } = fakeProvider(call => call.instructions.includes('cuts across') ? { question: 'q?' } : call.instructions.includes('linked two ideas') ? { items: [] } : { learning: null, reasonInSource: false, items: [] });
  const goal = { courseGoal: 'Cloud literacy', workspaceGoal: 'Pass the AWS exam' };
  await ai.generateItems({ ...generationInput, ...goal });
  await ai.extractLearning({ ...goal, pages: [{ page: 1, text: section }], annotations: [], threads: [{ page: 1, quote: 'Retrieval practice strengthens memory.', question: 'Why?' }], existingTags: [], existingConcepts: [], typeRegistry: [], maxConcepts: 1 });
  await ai.generateLinkItem({ ...goal, ideas: [{ title: 'a', sourceText: section }, { title: 'b', sourceText: section }] });
  await ai.weeklyQuestion({ ...goal, concepts: ['a', 'b'] });
  for (const call of calls) {
    assert.deepEqual([(call.payload as typeof goal).workspaceGoal, (call.payload as typeof goal).courseGoal], [goal.workspaceGoal, goal.courseGoal]);
    assert.match(call.instructions, /workspaceGoal, or courseGoal when there is no workspaceGoal/);
  }
  assert.equal((calls[1].payload as { threads: { question: string }[] }).threads[0].question, 'Why?');
  assert.match(calls[1].instructions, /up to seven key points/); assert.doesNotMatch(calls[1].instructions, /three to seven/);
});

test("the book's own exercises are kept first and outside the concept limits", () => {
  const sectionText = 'Power rule: the derivative of x^n is n x^(n-1). Exercises. Differentiate x^13. Differentiate x^5. Differentiate x^2.';
  const item = (title: string, form: string, prompt: string, sourceQuote: string, bookExercise?: boolean) => ({ conceptTitle: title, existingConceptId: null, typeKey: null, typeName: null,
    importance: 3, association: false, form, phrasings: [prompt, `${prompt}?`], reference: 'n x^(n-1)', sourceQuote, selfContained: true, asksWhy: false, block: null,
    ...(bookExercise === undefined ? {} : { bookExercise }) });
  const own = item('Power rule', 'recall', 'State the power rule', 'Power rule: the derivative of x^n is n x^(n-1).');
  const exercises = ['x^13', 'x^5', 'x^2'].map(x => item('Differentiating powers', 'problem', `Differentiate ${x}`, `Differentiate ${x}.`, true));
  const kept = selectGeneratedItems([own, ...exercises], { existingConcepts: [], sectionText, maxConcepts: 1 });
  assert.deepEqual(kept.map(i => [i.phrasings[0], i.bookExercise]), [['Differentiate x^13', true], ['Differentiate x^5', true], ['Differentiate x^2', true], ['State the power rule', undefined]]);
  // Only problem items can be book exercises, and items without the flag are Imprint's own.
  const flagged = selectGeneratedItems([{ ...own, bookExercise: true }], { existingConcepts: [], sectionText, maxConcepts: 1 });
  assert.equal(flagged[0]?.bookExercise, undefined);
});
