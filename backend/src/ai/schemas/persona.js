import { z } from 'zod';

/**
 * Output contract for the persona_card and practice_persona routes (doc 09
 * step 5.1, doc 08 section 4). Counts and ID checks are done in code
 * (services/roleplay/persona.service.js), not in the schema, because strict
 * structured outputs do not support array length limits.
 */
export const personaCardSchema = z.object({
  name: z.string().describe('Fictional full name of the buyer'),
  title: z.string().describe('Job title, e.g. "CEO and co-founder"'),
  company: z.object({
    name: z.string().describe('Fictional company name; never a real company'),
    industry: z.string(),
    employees: z.number().int(),
    team_setup: z.string().describe('Office, remote or hybrid, locations and shifts'),
    about: z.string().describe('One or two sentences on what the company does'),
  }),
  scenario_brief: z.string().describe('Shown to the salesperson before the call: who the buyer is and how the call came about. Reveals no hidden objection.'),
  situation: z.string().describe('What is going on at the company and why the buyer is looking now'),
  current_tools: z.string().describe('How they track work and time today'),
  pains: z.array(z.string()),
  goals: z.array(z.string()),
  success_measures: z.array(z.string()),
  budget_and_process: z.string().describe('Budget attitude, who else decides, timeline'),
  personality: z.string().describe('How the buyer talks: pace, tone, what they like and dislike'),
  company_facts: z.array(z.string()).describe('Facts shared only when a good discovery question earns them'),
  hidden_objections: z.array(
    z.object({
      objection_id: z.string().describe('ID from the candidate list, e.g. "O3"'),
      raise_as: z.string().describe('How the buyer says it, in their own words'),
      when: z.string().describe('When in the conversation it comes up'),
      satisfied_when: z.string().describe('What the salesperson must do or show for the buyer to accept the answer'),
    }),
  ),
  next_step_conditions: z.string().describe('What must happen before the buyer agrees to a trial, a team demo or a proposal'),
});

/** Fields of the card a learner may see before and during the call. */
export function publicPersona(persona) {
  const c = persona.card || {};
  return {
    id: persona.id,
    name: c.name || persona.name,
    title: c.title || persona.role,
    company: c.company ? { name: c.company.name, industry: c.company.industry, employees: c.company.employees, team_setup: c.company.team_setup, about: c.company.about } : null,
    scenario_brief: c.scenario_brief || '',
    role: persona.role,
    industry: persona.industry,
    company_size: persona.company_size,
    team_type: persona.team_type,
    need: persona.need,
    is_certification: persona.is_certification,
    status: persona.status,
  };
}
