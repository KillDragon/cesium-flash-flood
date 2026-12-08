// src/ui/toolbar.ts — top action bar (Task 14).
//
// Contract (plan Task 14 + binding global constraints, ruling R2):
//   - createToolbar(container, actions, scenes) appends a horizontal bar and
//     returns it: buttons 画多边形 / 点水源 / 示例多边形, a 场景 select fed by
//     `scenes`, a spacer, and 重置. Every control fires exactly one action
//     callback; this module never touches Cesium or app state.
//   - Ruling R2: the scenes parameter uses a LOCAL structural type
//     ({ id, name }) — it does NOT import a SceneDef from a future module, so
//     Task 15's definition cannot create an ordering dependency here.
//   - 画多边形 and 点水源 are mode buttons with exclusive active state
//     (clicking one activates it and deactivates the sibling; clicking the
//     active one clears it); the action still fires on every click, and the
//     app decides what a repeated click means. 示例多边形 / 重置 are momentary.
//   - This file is the single wiring point for the repo-wide UI stylesheet:
//     the `import './styles.css'` below ships every ui/* style from any entry
//     that pulls the toolbar in (the app entry imports this module).
// @ts-expect-error TS2882 — CSS side-effect import; vite resolves it (no
// ambient "*.css" module declaration exists in this tsconfig).
import './styles.css';

/** Action callbacks wired to the toolbar controls. */
export interface ToolbarActions {
  /** 画多边形 clicked — arm polygon drawing. */
  onDraw(): void;
  /** 点水源 clicked — arm source-point picking. */
  onSourcePoint(): void;
  /** 示例多边形 clicked — load the built-in example polygon. */
  onExample(): void;
  /** A scene was chosen from the 场景 select. */
  onScene(id: string): void;
  /** 重置 clicked — reset view and state. */
  onReset(): void;
}

/**
 * Builds the toolbar and appends it to `container`.
 *
 * `scenes` feeds the 场景 dropdown; it is deliberately a local structural
 * type (ruling R2) so any `{ id, name }` array satisfies it.
 */
export function createToolbar(
  container: HTMLElement,
  actions: ToolbarActions,
  scenes: Array<{ id: string; name: string }>,
): HTMLElement {
  const root = document.createElement('div');
  root.className = 'toolbar';

  const modeButtons: HTMLButtonElement[] = [];
  const addModeButton = (label: string, title: string, onClick: () => void): void => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toolbar__btn toolbar__btn--mode';
    btn.textContent = label;
    btn.title = title;
    btn.addEventListener('click', () => {
      const wasActive = btn.classList.contains('is-active');
      for (const other of modeButtons) other.classList.remove('is-active');
      if (!wasActive) btn.classList.add('is-active');
      onClick();
    });
    modeButtons.push(btn);
    root.appendChild(btn);
  };

  addModeButton('画多边形', '在地图上单击绘制淹没范围多边形', actions.onDraw);
  addModeButton('点水源', '在地图上点选水源位置', actions.onSourcePoint);

  const example = document.createElement('button');
  example.type = 'button';
  example.className = 'toolbar__btn';
  example.textContent = '示例多边形';
  example.title = '载入示例多边形并开始模拟';
  example.addEventListener('click', actions.onExample);
  root.appendChild(example);

  const sceneGroup = document.createElement('label');
  sceneGroup.className = 'toolbar__scene';

  const sceneLabel = document.createElement('span');
  sceneLabel.textContent = '场景';
  sceneGroup.appendChild(sceneLabel);

  const sceneSelect = document.createElement('select');
  sceneSelect.className = 'toolbar__scene-select';
  sceneSelect.title = '选择演示场景';
  for (const scene of scenes) {
    const option = document.createElement('option');
    option.value = scene.id;
    option.textContent = scene.name;
    sceneSelect.appendChild(option);
  }
  sceneSelect.addEventListener('change', () => actions.onScene(sceneSelect.value));
  sceneGroup.appendChild(sceneSelect);
  root.appendChild(sceneGroup);

  const spacer = document.createElement('div');
  spacer.className = 'toolbar__spacer';
  root.appendChild(spacer);

  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'toolbar__btn';
  reset.textContent = '重置';
  reset.title = '重置视角与模拟状态';
  reset.addEventListener('click', actions.onReset);
  root.appendChild(reset);

  container.appendChild(root);
  return root;
}
