/*
 * 外观配色面板：7 张浅色卡 + 圆形色轮（中心白、外缘彩色、对径互补）+ 色号输入 + 无限制调色开关。
 * 浏览器全局：window.Appearance；Node：require('./lib/appearance.js')
 * 契约：Appearance.mount(container, initial, { preview, save })
 *   initial = { color: '#f9fafb', unrestricted: false }
 *   preview(value) 同步，负责实时染色；save(value) 异步持久化，拒绝时界面回到上次保存值并提示。
 *   拖动中只 preview，指针释放、键盘动作、色卡、开关和色号输入才 save。
 * CSP 安全：只用 textContent 与 CSSOM setProperty，不拼 innerHTML、不写内联 style 属性。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Appearance = factory(root);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const DEFAULT_VALUE = Object.freeze({ color: '#f9fafb', unrestricted: false });
  // 判定区间按需求为 HSL 明度 91%–95%、饱和度 ≤60%；取色点向内收一点，保证 8 位通道取整后仍落在区间内。
  const LIGHT = Object.freeze({ minL: 91, maxL: 95, maxS: 60, safeMinL: 91.3, safeMaxL: 94.7, safeMaxS: 58 });
  const SWATCHES = [
    { key: 'gray', name: '默认浅灰', color: DEFAULT_VALUE.color },
    { key: 'green', name: '浅绿', color: '#e2efe4' },
    { key: 'pink', name: '浅粉', color: '#f7e7ea' },
    { key: 'blue', name: '浅蓝', color: '#e4ecf7' },
    { key: 'yellow', name: '浅黄', color: '#f7f2e0' },
    { key: 'purple', name: '浅紫', color: '#eee7f6' },
    { key: 'cream', name: '暖米白', color: '#f4efe6' },
  ];
  const WHEEL_SIZE = 180;
  const HUE_STEP = 3;
  const HUE_STEP_LARGE = 15;
  const SAT_STEP = 0.05;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function normalizeHex(input) {
    const raw = String(input == null ? '' : input).trim().replace(/^#/, '');
    return /^[0-9a-fA-F]{6}$/.test(raw) ? '#' + raw.toLowerCase() : '';
  }

  function hexToRgb(hex) {
    const value = normalizeHex(hex);
    if (!value) return null;
    return {
      r: parseInt(value.slice(1, 3), 16),
      g: parseInt(value.slice(3, 5), 16),
      b: parseInt(value.slice(5, 7), 16),
    };
  }

  function channel(value) {
    const byte = clamp(Math.round(value), 0, 255);
    return byte.toString(16).padStart(2, '0');
  }

  function rgbToHex(rgb) {
    if (!rgb) return '';
    return '#' + channel(rgb.r) + channel(rgb.g) + channel(rgb.b);
  }

  function rgbToHsl(rgb) {
    if (!rgb) return { h: 0, s: 0, l: 0 };
    const r = rgb.r / 255;
    const g = rgb.g / 255;
    const b = rgb.b / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const delta = max - min;
    if (delta < 1e-9) return { h: 0, s: 0, l: l * 100 };
    const s = delta / (1 - Math.abs(2 * l - 1));
    let h;
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
    return { h, s: s * 100, l: l * 100 };
  }

  function hslToRgb(h, s, l) {
    const hue = ((h % 360) + 360) % 360;
    const sat = clamp(s, 0, 100) / 100;
    const light = clamp(l, 0, 100) / 100;
    const c = (1 - Math.abs(2 * light - 1)) * sat;
    const x = c * (1 - Math.abs((hue / 60) % 2 - 1));
    const m = light - c / 2;
    let rgb;
    if (hue < 60) rgb = [c, x, 0];
    else if (hue < 120) rgb = [x, c, 0];
    else if (hue < 180) rgb = [0, c, x];
    else if (hue < 240) rgb = [0, x, c];
    else if (hue < 300) rgb = [x, 0, c];
    else rgb = [c, 0, x];
    return {
      r: Math.round((rgb[0] + m) * 255),
      g: Math.round((rgb[1] + m) * 255),
      b: Math.round((rgb[2] + m) * 255),
    };
  }

  function hslToHex(h, s, l) {
    return rgbToHex(hslToRgb(h, s, l));
  }

  function isLightColor(hex) {
    const color = normalizeHex(hex);
    if (!color) return false;
    if (color === DEFAULT_VALUE.color) return true;
    // 真实口径：HSL 明度 91%–95%、饱和度 ≤60%，合法浅色原样保留；越界才用取色安全值收回。
    const { s, l } = rgbToHsl(hexToRgb(color));
    return l >= LIGHT.minL - 1e-9 && l <= LIGHT.maxL + 1e-9 && s <= LIGHT.maxS + 1e-9;
  }

  function clampToLight(hex) {
    const color = normalizeHex(hex);
    if (!color) return DEFAULT_VALUE.color;
    if (isLightColor(color)) return color;
    const hsl = rgbToHsl(hexToRgb(color));
    return hslToHex(hsl.h, Math.min(hsl.s, LIGHT.safeMaxS), clamp(hsl.l, LIGHT.safeMinL, LIGHT.safeMaxL));
  }

  function complementary(hex) {
    const hsl = rgbToHsl(hexToRgb(hex));
    return hslToHex(hsl.h + 180, hsl.s, hsl.l);
  }

  function wheelPointToHs(x, y, size) {
    const span = Number.isFinite(size) && size > 0 ? size : WHEEL_SIZE;
    const radius = span / 2;
    const dx = x - radius;
    const dy = y - radius;
    const distance = Math.hypot(dx, dy);
    const sNorm = clamp(distance / radius, 0, 1);
    const h = distance < 1e-6 ? 0 : (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
    return { h, sNorm };
  }

  function hsToWheelPoint(h, sNorm, size) {
    const span = Number.isFinite(size) && size > 0 ? size : WHEEL_SIZE;
    const radius = span / 2;
    const angle = (h * Math.PI) / 180;
    return { x: radius + Math.cos(angle) * radius * sNorm, y: radius + Math.sin(angle) * radius * sNorm };
  }

  function colorFromHs(h, sNorm, unrestricted, lightness) {
    const sat = clamp(sNorm, 0, 1);
    if (unrestricted) return hslToHex(h, sat * 100, clamp(lightness, 0, 100));
    return hslToHex(h, sat * LIGHT.safeMaxS, LIGHT.safeMaxL - sat * (LIGHT.safeMaxL - LIGHT.safeMinL));
  }

  function sandbox() {
    const doc = root.document;
    if (!doc || typeof doc.createElement !== 'function') return null;
    return doc;
  }

  function mount(container, initial, hooks) {
    const doc = sandbox();
    if (!doc || !container || typeof container.appendChild !== 'function') {
      throw new Error('外观面板需要可挂载的容器');
    }
    const callbacks = hooks && typeof hooks === 'object' ? hooks : {};
    const initialValue = initial && typeof initial === 'object' ? initial : DEFAULT_VALUE;
    const state = {
      color: normalizeHex(initialValue.color) || DEFAULT_VALUE.color,
      unrestricted: initialValue.unrestricted === true,
    };
    if (!state.unrestricted && !isLightColor(state.color)) state.color = clampToLight(state.color);

    let saved = { ...state };
    let note = '';
    let commitSeq = 0;
    let queue = Promise.resolve();
    const listeners = new AbortController();
    const options = { signal: listeners.signal };

    const element = (tag, className, text) => {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = text;
      return node;
    };

    const card = element('div', 'appearance-card');
    const head = element('div', 'appearance-head');
    const title = element('div', 'appearance-title');
    title.append(element('strong', '', '外观配色'), element('small', '', '侧栏、顶栏和外框共用底色，本机所有档案通用。'));
    const resetButton = element('button', 'btn tiny appearance-reset', '恢复默认');
    resetButton.type = 'button';
    resetButton.setAttribute('title', '恢复默认浅灰 #f9fafb，并关闭无限制调色');
    head.append(title, resetButton);

    const swatchRow = element('div', 'appearance-swatches');
    swatchRow.setAttribute('role', 'group');
    swatchRow.setAttribute('aria-label', '浅色预设');
    const swatchButtons = SWATCHES.map(swatch => {
      const button = element('button', 'appearance-swatch', '');
      button.type = 'button';
      button.dataset.swatch = swatch.key;
      button.dataset.color = swatch.color;
      button.style.backgroundColor = swatch.color;
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-label', swatch.name + ' ' + swatch.color);
      button.setAttribute('title', swatch.name + ' ' + swatch.color);
      button.addEventListener('click', () => {
        note = '';
        apply({ color: swatch.color, unrestricted: state.unrestricted });
        commit();
      }, options);
      swatchRow.append(button);
      return button;
    });

    const body = element('div', 'appearance-body');
    const wheelWrap = element('div', 'appearance-wheel-wrap');
    const wheel = element('canvas', 'appearance-wheel');
    wheel.width = WHEEL_SIZE;
    wheel.height = WHEEL_SIZE;
    wheel.tabIndex = 0;
    wheel.setAttribute('role', 'slider');
    wheel.setAttribute('aria-label', '色轮：左右键改色相，上下键改鲜艳度，Shift 加大步长');
    wheel.setAttribute('aria-valuemin', '0');
    wheel.setAttribute('aria-valuemax', '359');
    const dot = element('span', 'appearance-wheel-dot');
    dot.setAttribute('aria-hidden', 'true');
    wheelWrap.append(wheel, dot);

    const fields = element('div', 'appearance-fields');
    const hexField = element('label', 'appearance-field');
    hexField.append(element('span', 'appearance-field-label', '色号'));
    const hexInput = element('input', 'appearance-hex');
    hexInput.type = 'text';
    hexInput.spellcheck = false;
    hexInput.autocomplete = 'off';
    hexInput.maxLength = 7;
    hexInput.placeholder = '#f9fafb';
    hexInput.setAttribute('aria-label', '外框色号，6 位十六进制，例如 #f9fafb');
    hexField.append(hexInput);

    const lightField = element('label', 'appearance-field appearance-lightness');
    lightField.append(element('span', 'appearance-field-label', '明度'));
    const lightInput = element('input', 'appearance-lightness-input');
    lightInput.type = 'range';
    lightInput.min = '0';
    lightInput.max = '100';
    lightInput.step = '1';
    lightInput.setAttribute('aria-label', '明度（仅在无限制调色时生效）');
    lightField.append(lightInput);

    const status = element('p', 'appearance-status');
    status.setAttribute('role', 'status');
    fields.append(hexField, lightField, status);

    const switchLabel = element('label', 'appearance-switch');
    const switchText = element('span', 'appearance-switch-text');
    switchText.append(
      element('strong', '', '无限制调色'),
      element('small', '', '可选择深色、黑白和调节明度。关闭后自动调回浅色。'),
    );
    const switchInput = element('input', 'appearance-switch-input');
    switchInput.type = 'checkbox';
    switchInput.setAttribute('role', 'switch');
    switchInput.setAttribute('aria-label', '无限制调色');
    switchLabel.append(switchText, switchInput);

    body.append(wheelWrap, fields);
    card.append(head, swatchRow, body, switchLabel);
    container.replaceChildren(card);

    function hsl() {
      return rgbToHsl(hexToRgb(state.color));
    }

    function wheelLightness() {
      const { l } = hsl();
      // 纯黑和纯白无法呈现色相，重新在色轮选色时回到中等明度。
      return l === 0 || l === 100 ? 50 : l;
    }

    function value() {
      return { color: state.color, unrestricted: state.unrestricted };
    }

    function setStatus(message, danger) {
      status.textContent = message || '';
      status.classList.toggle('is-error', danger === true);
    }

    function paintWheel() {
      const context = wheel.getContext('2d');
      if (!context) return;
      const ratio = clamp(Number(root.devicePixelRatio) || 1, 1, 1.5);
      const size = Math.round(WHEEL_SIZE * ratio);
      if (wheel.width !== size) { wheel.width = size; wheel.height = size; }
      const image = context.createImageData(size, size);
      const data = image.data;
      const radius = size / 2;
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          const offset = (y * size + x) * 4;
          const dx = x + 0.5 - radius;
          const dy = y + 0.5 - radius;
          const distance = Math.hypot(dx, dy);
          if (distance > radius) { data[offset + 3] = 0; continue; }
          const hue = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
          const ratio = distance / radius;
          // 色轮展示全色相，限制仅作用于选中的底色。
          const rgb = hslToRgb(hue, 100, 100 - ratio * 50);
          data[offset] = rgb.r;
          data[offset + 1] = rgb.g;
          data[offset + 2] = rgb.b;
          data[offset + 3] = 255;
        }
      }
      context.putImageData(image, 0, 0);
    }

    function render() {
      const hslValue = hsl();
      if (doc.activeElement !== hexInput) hexInput.value = state.color;
      hexInput.setAttribute('aria-invalid', 'false');
      const ratio = clamp(state.unrestricted ? hslValue.s / 100 : hslValue.s / LIGHT.safeMaxS, 0, 1);
      const point = hsToWheelPoint(hslValue.h, state.color === DEFAULT_VALUE.color ? 0 : ratio, WHEEL_SIZE);
      dot.style.setProperty('left', point.x.toFixed(1) + 'px');
      dot.style.setProperty('top', point.y.toFixed(1) + 'px');
      dot.style.setProperty('background-color', state.color);
      lightField.classList.toggle('is-hidden', !state.unrestricted);
      if (state.unrestricted) lightInput.value = String(Math.round(hslValue.l));
      switchLabel.classList.toggle('is-checked', state.unrestricted);
      switchInput.checked = state.unrestricted;
      for (const button of swatchButtons) {
        const active = button.dataset.color === state.color;
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      wheel.setAttribute('aria-valuenow', String(Math.round(hslValue.h) % 360));
      wheel.setAttribute('aria-valuetext', state.color + '，色相 ' + Math.round(hslValue.h) + '°，鲜艳度 ' +
        Math.round(ratio * 100) + '%' + (state.unrestricted ? '，明度 ' + Math.round(hslValue.l) + '%' : '，浅色限制'));
    }

    function preview() {
      if (typeof callbacks.preview === 'function') callbacks.preview(value());
    }

    function apply(next) {
      state.color = normalizeHex(next && next.color) || state.color;
      if (next && typeof next.unrestricted === 'boolean') state.unrestricted = next.unrestricted;
      if (!state.unrestricted && !isLightColor(state.color)) state.color = clampToLight(state.color);
      render();
      preview();
    }

    function commit() {
      const next = value();
      const seq = ++commitSeq;
      queue = queue.then(async () => {
        try {
          if (typeof callbacks.save === 'function') await callbacks.save({ ...next });
          saved = { ...next };
          if (seq === commitSeq) setStatus(note ? note + ' · 已保存' : '已保存', false);
        } catch (error) {
          if (seq !== commitSeq) return;
          note = '';
          apply({ ...saved });
          hexInput.value = state.color;
          setStatus('保存失败：' + ((error && error.message) || '未知原因') + '，已恢复到上次保存的配色', true);
        }
      });
      return queue;
    }

    function rect() {
      const box = wheel.getBoundingClientRect();
      return box && box.width > 0 ? box : { left: 0, top: 0, width: WHEEL_SIZE, height: WHEEL_SIZE };
    }

    function dragTo(event) {
      const box = rect();
      const hs = wheelPointToHs(event.clientX - box.left, event.clientY - box.top, box.width);
      note = '';
      apply({ color: colorFromHs(hs.h, hs.sNorm, state.unrestricted, wheelLightness()) });
    }

    let dragging = null;
    wheel.addEventListener('pointerdown', event => {
      if (dragging || event.button !== 0) return;
      dragging = { id: event.pointerId, initial: value() };
      if (typeof wheel.setPointerCapture === 'function') {
        try { wheel.setPointerCapture(event.pointerId); } catch (error) { /* 指针已释放 */ }
      }
      wheel.focus({ preventScroll: true });
      dragTo(event);
      event.preventDefault();
    }, options);
    wheel.addEventListener('pointermove', event => {
      if (dragging?.id !== event.pointerId) return;
      dragTo(event);
      event.preventDefault();
    }, options);
    const release = event => {
      if (dragging?.id !== event.pointerId) return;
      const previous = dragging.initial;
      dragging = null;
      if (event.type === 'pointercancel') { apply(previous); return; }
      commit();
    };
    wheel.addEventListener('pointerup', release, options);
    wheel.addEventListener('pointercancel', release, options);

    wheel.addEventListener('keydown', event => {
      const hslValue = hsl();
      let ratio = clamp(state.unrestricted ? hslValue.s / 100 : hslValue.s / LIGHT.safeMaxS, 0, 1);
      let hue = hslValue.h;
      const step = event.shiftKey ? HUE_STEP_LARGE : HUE_STEP;
      if (event.key === 'ArrowLeft') hue = (hue - step + 360) % 360;
      else if (event.key === 'ArrowRight') hue = (hue + step) % 360;
      else if (event.key === 'ArrowUp') ratio = clamp(ratio + SAT_STEP, 0, 1);
      else if (event.key === 'ArrowDown') ratio = clamp(ratio - SAT_STEP, 0, 1);
      else if (event.key === 'Home') ratio = 0;
      else if (event.key === 'End') ratio = 1;
      else return;
      event.preventDefault();
      note = '';
      apply({ color: colorFromHs(hue, ratio, state.unrestricted, wheelLightness()) });
      commit();
    }, options);

    hexInput.addEventListener('focus', () => hexInput.select(), options);
    hexInput.addEventListener('change', commitHex, options);
    hexInput.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); commitHex(); }
      else if (event.key === 'Escape') { hexInput.value = state.color; hexInput.blur(); }
    }, options);

    function commitHex() {
      const raw = hexInput.value.trim();
      if (raw === state.color) return;
      const hex = normalizeHex(raw);
      if (!hex) {
        hexInput.value = state.color;
        hexInput.setAttribute('aria-invalid', 'true');
        setStatus('色号应为 6 位十六进制，例如 #f9fafb', true);
        return;
      }
      const applied = state.unrestricted ? hex : clampToLight(hex);
      note = applied === hex ? '' : '已收回到浅色范围，实际使用 ' + applied;
      apply({ color: applied, unrestricted: state.unrestricted });
      hexInput.value = state.color;
      setStatus(note, false);
      commit();
    }

    lightInput.addEventListener('input', () => {
      if (!state.unrestricted) return;
      const hslValue = hsl();
      note = '';
      apply({ color: hslToHex(hslValue.h, hslValue.s, Number(lightInput.value)), unrestricted: true });
    }, options);
    lightInput.addEventListener('change', () => {
      if (state.unrestricted) commit();
    }, options);

    switchInput.addEventListener('change', () => {
      note = '';
      apply({ color: state.color, unrestricted: switchInput.checked });
      commit();
    }, options);

    resetButton.addEventListener('click', () => {
      note = '';
      apply({ ...DEFAULT_VALUE });
      commit();
    }, options);

    render();
    paintWheel();
    preview();

    return {
      value,
      setValue(next) {
        apply({ ...next });
      },
      destroy() {
        listeners.abort();
        container.replaceChildren();
      },
    };
  }

  return {
    mount,
    DEFAULTS: DEFAULT_VALUE,
    LIGHT,
    SWATCHES,
    WHEEL_SIZE,
    normalizeHex,
    hexToRgb,
    rgbToHex,
    rgbToHsl,
    hslToRgb,
    hslToHex,
    isLightColor,
    clampToLight,
    complementary,
    wheelPointToHs,
    hsToWheelPoint,
    colorFromHs,
  };
});
