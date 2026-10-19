'use server';
/**
 * @fileOverview Categorises Drive files by name and MIME type.
 *
 * The model returns a single broad category (from a fixed vocabulary, so the
 * UI can colour-code it consistently) plus a handful of free-form keyword tags.
 */

import { ai, z } from '@/ai/genkit';

/** Kept fixed so Drive can map each category to a stable colour. */
export const CATEGORIES = [
  'Work',
  'Personal',
  'Code',
  'Media',
  'Documents',
  'Finance',
  'Health',
  'Education',
  'Travel',
  'Software',
  'Archive',
  'Other',
] as const;

const FileInputSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string().optional(),
  size: z.string().optional(),
});

const AutoTagInputSchema = z.object({
  files: z.array(FileInputSchema).describe('The files to categorise.'),
});

const AutoTagOutputSchema = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      category: z.enum(CATEGORIES).describe('One of the allowed categories.'),
      tags: z
        .array(z.string())
        .max(5)
        .describe('Up to five short, lowercase, single-word tags.'),
    }),
  ),
});

export type AutoTagResult = z.infer<typeof AutoTagOutputSchema>['results'][number];

export async function autoTagFiles(input: z.infer<typeof AutoTagInputSchema>) {
  return autoTagFilesFlow(input);
}

const autoTagPrompt = ai.definePrompt({
  name: 'autoTagFilesPrompt',
  input: { schema: AutoTagInputSchema },
  output: { schema: AutoTagOutputSchema },
  prompt: `You are the file organisation assistant inside Xakteir Drive.
You will be given a list of files. For each one, return:
- category: exactly one of these — ${CATEGORIES.join(', ')}.
  Choose "Other" only when nothing else plausibly fits.
- tags: at most 5 short lowercase single-word tags describing the file's likely
  subject matter. Use [] when the filename carries no useful signal (for example
  "IMG_4821.png"). Never invent a tag that the filename does not support.

FILES:
{{#each files}}
- id: {{this.id}} | name: {{{this.name}}} | type: {{this.type}} | size: {{this.size}}
{{/each}}

Return one result per file, keeping the same ids.`,
});

const autoTagFilesFlow = ai.defineFlow(
  {
    name: 'autoTagFilesFlow',
    inputSchema: AutoTagInputSchema,
    outputSchema: AutoTagOutputSchema,
  },
  async (input) => {
    const { output } = await autoTagPrompt(input);
    return { results: output?.results ?? [] };
  },
);
