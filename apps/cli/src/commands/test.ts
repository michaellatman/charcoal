import { testStack } from '../actions/test';
import { SCOPE } from '../lib/engine/scope_spec';
import { graphite } from '../lib/runner';
import type { argsT } from './stack-commands/test';

export {
  aliases,
  args,
  builder,
  command,
  description,
} from './stack-commands/test';

export const canonical = 'test';

export const handler = async (argv: argsT): Promise<void> =>
  graphite(argv, canonical, async (context) =>
    testStack(
      { scope: SCOPE.STACK, includeTrunk: argv.trunk, command: argv.command },
      context
    )
  );
