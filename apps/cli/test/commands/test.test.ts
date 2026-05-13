import { BasicScene } from '../lib/scenes/basic_scene';
import { configureTest } from '../lib/utils/configure_test';

const scene = new BasicScene();

describe(`(${scene}): test shorthand`, function () {
  configureTest(this, scene);

  it('runs outside a TTY', () => {
    scene.repo.createChange('a');
    scene.repo.runCliCommand(['branch', 'create', 'a', '-m', 'a']);

    scene.repo.runCliCommand(['test', 'true']);
  });
});
