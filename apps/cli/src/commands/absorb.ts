import yargs from 'yargs';
import { absorbAction } from '../actions/absorb/action';
import { graphite } from '../lib/runner';

const args = {
  apply: {
    type: 'boolean',
    describe:
      'Apply the plan: amend each routed hunk into its target branch and restack. Without this flag, prints a dry-run plan as JSON.',
    demandOption: false,
    default: false,
  },
  plan: {
    type: 'string',
    describe:
      'Path to a plan JSON file (as produced by a dry-run). Use this to override auto-routing, especially for "unsure" hunks.',
    demandOption: false,
  },
  out: {
    type: 'string',
    describe:
      'Write the dry-run plan to this path instead of stdout (only used when not applying).',
    demandOption: false,
  },
  'keep-unsure': {
    type: 'boolean',
    describe:
      'When applying, treat "unsure" hunks as "skip" instead of aborting. They will remain in the working tree.',
    demandOption: false,
    default: false,
  },
  json: {
    type: 'boolean',
    describe:
      'Always emit JSON. The default is JSON for dry-runs and a human summary for --apply.',
    demandOption: false,
    default: false,
  },
} as const;

type argsT = yargs.Arguments<yargs.InferredOptionTypes<typeof args>>;

export const command = 'absorb';
export const canonical = 'absorb';
export const description =
  'Distribute working-tree changes into the right commits across the stack. Dry-run by default; pass --apply to amend + restack.';
export const builder = args;
export const aliases = [];
export const handler = async (argv: argsT): Promise<void> => {
  return graphite(argv, canonical, async (context) =>
    absorbAction(
      {
        apply: argv.apply,
        planPath: argv.plan,
        outPath: argv.out,
        keepUnsure: argv['keep-unsure'],
        json: argv.json,
      },
      context
    )
  );
};
