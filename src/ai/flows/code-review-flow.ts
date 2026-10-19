'use server';
/**
 * @fileOverview Real AI code review + auto-fix engine for the XakCode IDE.
 *
 * - codeReviewer  - Performs a genuine LLM review of a source file and returns
 *                   structured, actionable insights with severity + confidence.
 * - codeAutoFixer - Rewrites a file so that a specific reviewer finding is
 *                   resolved, returning the complete patched source.
 *
 * Both are real Genkit flows backed by the configured model. No heuristics,
 * no canned responses, no simulation.
 */

import {ai} from '@/ai/genkit';
import {z} from 'genkit';

const InsightTypeSchema = z
  .enum(['warning', 'suggestion', 'error', 'optimization'])
  .describe(
    'error = a real defect or bug. warning = risky pattern likely to cause problems. ' +
      'suggestion = maintainability or style improvement. optimization = performance or efficiency gain.',
  );

const InsightSchema = z.object({
  type: InsightTypeSchema,
  line: z
    .number()
    .optional()
    .describe('1-based line number in the supplied source where the issue occurs.'),
  message: z.string().describe('One sentence describing the problem.'),
  suggestion: z.string().describe('The concrete change that resolves the problem.'),
  confidence: z
    .number()
    .describe('Confidence between 0 and 1 that this finding is real and correctly located.'),
});

const CodeReviewInputSchema = z.object({
  fileName: z.string().describe('Name of the file being reviewed, including extension.'),
  code: z.string().describe('Full source code of the file.'),
  context: z
    .string()
    .optional()
    .describe('Surrounding project context, such as other file names or a short brief.'),
});

export type CodeReviewInput = z.infer<typeof CodeReviewInputSchema>;

const CodeReviewOutputSchema = z.object({
  score: z.number().describe('Overall code health from 0 to 100.'),
  summary: z.string().describe('Two or three sentence overall assessment of the file.'),
  insights: z
    .array(InsightSchema)
    .describe(
      'Every genuine issue found, ordered by severity (errors first, then warnings, ' +
        'then suggestions, then optimizations). Return an empty array if the file is clean.',
    ),
});

export type CodeReviewOutput = z.infer<typeof CodeReviewOutputSchema>;

const reviewPrompt = ai.definePrompt({
  name: 'xakCodeReviewerPrompt',
  input: {schema: CodeReviewInputSchema},
  output: {schema: CodeReviewOutputSchema},
  prompt: `You are a meticulous senior software engineer performing a code review.

File: {{{fileName}}}
Project context: {{{context}}}

Source code under review:
\`\`\`
{{{code}}}
\`\`\`

Review this code and report every genuine finding. Rules:
- Only report real, concrete problems you can point at in the code. Never invent issues to fill the list.
- For each finding, give the exact 1-based line number where the problem occurs, or omit it if the issue spans the whole file.
- Be specific about the fix in \`suggestion\`. Write actual code, not "consider using ...".
- \`confidence\` must reflect how certain you are. Use 0.9+ only for things you can see directly, 0.6-0.8 for likely-but-context-dependent issues, and below 0.6 for style preferences.
- Check correctness, security, accessibility, React/JSX idioms, error handling, and performance.
- If the code is genuinely clean, return an empty \`insights\` array rather than filler.`,
});

const reviewFlow = ai.defineFlow(
  {
    name: 'xakCodeReviewerFlow',
    inputSchema: CodeReviewInputSchema,
    outputSchema: CodeReviewOutputSchema,
  },
  async input => {
    const {output} = await reviewPrompt(input);
    return output!;
  },
);

export async function codeReviewer(input: CodeReviewInput): Promise<CodeReviewOutput> {
  return reviewFlow(input);
}

const AutoFixInputSchema = z.object({
  fileName: z.string().describe('Name of the file being fixed, including extension.'),
  code: z.string().describe('The full current source of the file.'),
  instruction: z
    .string()
    .describe('The specific change that must be made, taken from the reviewer finding.'),
});

export type AutoFixInput = z.infer<typeof AutoFixInputSchema>;

const AutoFixOutputSchema = z.object({
  code: z.string().describe('The complete fixed source file. Never a diff or a fragment.'),
  explanation: z.string().describe('What changed and why, in one short paragraph.'),
});

export type AutoFixOutput = z.infer<typeof AutoFixOutputSchema>;

const autoFixPrompt = ai.definePrompt({
  name: 'xakCodeAutoFixerPrompt',
  input: {schema: AutoFixInputSchema},
  output: {schema: AutoFixOutputSchema},
  prompt: `You are applying a single, targeted code fix.

File: {{{fileName}}}

Current source:
\`\`\`
{{{code}}}
\`\`\`

Required change: {{{instruction}}}

Return the COMPLETE updated file contents. Requirements:
- Preserve every part of the file that is unrelated to this fix. Do not refactor, rename, or reformat untouched code.
- Apply only the change described above.
- Keep the file valid and runnable.
- In \`explanation\`, state precisely what you changed.`,
});

const autoFixFlow = ai.defineFlow(
  {
    name: 'xakCodeAutoFixerFlow',
    inputSchema: AutoFixInputSchema,
    outputSchema: AutoFixOutputSchema,
  },
  async input => {
    const {output} = await autoFixPrompt(input);
    return output!;
  },
);

export async function codeAutoFixer(input: AutoFixInput): Promise<AutoFixOutput> {
  return autoFixFlow(input);
}
