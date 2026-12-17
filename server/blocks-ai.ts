import { promptReference } from 'imprint-plot/prompt';

/** How the agent chooses and writes a question's block (spec §6b). Added to every item-writing prompt. */
export const blockRules = `Blocks: an item may carry one interactive block when the skill needs more than words; most items carry none, so block is null. Choose by the skill:
- code, for programming: language python or javascript; starter is a stub to complete or code to fix; tests check behaviour; solution passes them. It runs with no network and only the standard library.
- plot, for functions, rates and trends: task predict (the learner moves sliders or edits lines to show what they expect; reveal holds the true lines) or set (the learner moves sliders until the condition in the question holds). source and reveal use the plot language below, without fences.
- image, for parts and places: a simple SVG diagram. label puts numbered spots on the parts to name; mark asks the learner to place marks. regions hold the answers as fractions of the width and height. Never write the answer's names in the SVG.
- scene, for 3D structures such as molecules, solids and mechanisms, built from boxes, spheres, cylinders, cones and tori; links draw lines between shapes. label numbers the parts to name, pick asks for parts (picks holds their indexes), slice asks what a cut through it shows.
- records, for a table or document to analyse, such as a historical source or a data set; the answer is a conclusion drawn from it.
- audio, for listening and pronunciation in a language; the computer's voice speaks say.
- sandbox, only when no other block can show it, for a small simulation: script is the body of async function (surface, h, state, submit). Draw with surface.show(h(tag, props, ...children)) using div, p, span, strong, button, input (range, number, checkbox), label, table and svg shapes; handle onClick, onInput and onChange; call submit(value) with a small JSON value whenever the learner's result changes; state is the last submitted value, or null.
The block poses the problem and never gives the answer or choices to pick from: the learner still answers on paper or aloud, except for code, where the code is the answer. Only the private fields (regions, solution, reveal, picks, expected) may hold the answer.
${promptReference}`;

export const blockGradingRule = `block, when present, is the interactive task the learner worked in: spec is what they were shown plus its private answer fields; result is what they did (code with its test results and output, marks on a figure as fractions of its width and height, the final plot source, the parts picked and the view of a 3D scene, a sandbox value). Grade the result together with the written or spoken answer; for code, the code and its tests are the answer. An untouched block is no evidence, not an error.`;
