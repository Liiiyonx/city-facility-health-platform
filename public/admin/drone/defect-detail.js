const LICENSE_URL = 'https://creativecommons.org/licenses/by/4.0/';
const TILE_STUDY = {
  creator: 'Chew, Samarakoon & Asmone (2025)',
  article: 'Tile Delamination on Façades of Tall Buildings',
  sourceUrl: 'https://www.mdpi.com/2075-5309/15/7/1054',
  license: 'CC BY 4.0',
  licenseUrl: LICENSE_URL
};
const CONCRETE_STUDY = {
  creator: 'Cho, Park, Cha & Oh (2018)',
  article: 'Development of Image Processing for Crack Detection on Concrete Structures through Terrestrial Laser Scanning Associated with the Octree Structure',
  sourceUrl: 'https://www.mdpi.com/2076-3417/8/12/2373',
  license: 'CC BY 4.0',
  licenseUrl: LICENSE_URL
};
const ROOF_STUDY = {
  creator: 'Kimura, Zhang & Fukuda (2019)',
  article: 'A Proposal for the Development of a Building Management System for Extending the Lifespan of Housing Complexes in Japan',
  sourceUrl: 'https://www.mdpi.com/2071-1050/11/20/5622',
  license: 'CC BY 4.0',
  licenseUrl: LICENSE_URL
};

export const DEFECT_REFERENCES = Object.freeze({
  crack: Object.freeze({
    type: 'crack',
    image: './assets/defect-references/crack.jpg',
    photoTitle: '混凝土墙面斜向裂缝',
    figure: '图 15(a) · 清晰裂缝案例',
    ...CONCRETE_STUDY
  }),
  hollow: Object.freeze({
    type: 'hollow',
    image: './assets/defect-references/hollow.jpg',
    photoTitle: '外墙马赛克脱粘与基材缺失',
    figure: 'Figure 10 · Debonding of mosaic in a patch',
    ...TILE_STUDY
  }),
  spall: Object.freeze({
    type: 'spall',
    image: './assets/defect-references/spall.jpg',
    photoTitle: '外墙饰面连续脱粘与表层缺失',
    figure: 'Figure 7 · Debonding of plaster from substrate',
    ...TILE_STUDY
  }),
  leak: Object.freeze({
    type: 'leak',
    image: './assets/defect-references/leak.jpg',
    photoTitle: '外墙底部潮湿与渗水痕迹',
    figure: 'Figure 6 · Raising dampness',
    ...TILE_STUDY
  }),
  corrosion: Object.freeze({
    type: 'corrosion',
    image: './assets/defect-references/corrosion.jpg',
    photoTitle: '女儿墙混凝土爆裂、钢筋外露与锈蚀相关损伤',
    figure: 'Figure 10(c) · Exposed reinforced steel bar',
    ...ROOF_STUDY
  }),
  sealant: Object.freeze({
    type: 'sealant',
    image: './assets/defect-references/sealant.jpg',
    photoTitle: '外墙接缝密封胶开裂与老化',
    figure: 'Figure 6 · Sealant deterioration',
    ...TILE_STUDY
  })
});

export function getDefectReference(type) {
  return Object.hasOwn(DEFECT_REFERENCES, type) ? DEFECT_REFERENCES[type] : null;
}

export function defectReferenceAlt(reference, label = '缺陷') {
  return `${label}真实参考照片：${reference.photoTitle}，非本设施实拍，非检测证据`;
}

export function defectReferenceAttribution(reference) {
  return `${reference.creator} · ${reference.article} · ${reference.figure} · ${reference.license} · 本平台裁剪/缩放`;
}

export function defectPhotoViewerMarkup() {
  return `<div class="photo-zoom" data-photo-zoom>
    <div class="photo-zoom-viewport" data-photo-zoom-viewport tabindex="0" role="group" aria-label="缺陷参考照片缩放查看，可滚轮或双指缩放，拖动移动">
      <img data-photo-zoom-image alt="" draggable="false">
      <div class="photo-zoom-error" data-photo-zoom-error role="status" hidden>参考照片加载失败，请检查本地资源是否完整。</div>
    </div>
    <div class="photo-zoom-toolbar">
      <div class="photo-zoom-actions">
        <button class="photo-zoom-button" type="button" data-photo-zoom-action="out" aria-label="缩小照片" disabled>−</button>
        <output class="photo-zoom-readout" data-photo-zoom-readout aria-live="polite">100%</output>
        <button class="photo-zoom-button" type="button" data-photo-zoom-action="in" aria-label="放大照片">+</button>
        <button class="photo-zoom-button photo-zoom-reset" type="button" data-photo-zoom-action="reset" aria-label="复位照片" disabled>复位</button>
      </div>
      <span class="photo-zoom-resolution" data-photo-zoom-resolution>读取原图尺寸…</span>
      <span class="photo-zoom-hint">滚轮 / 双指缩放 · 拖动查看</span>
    </div>
  </div>`;
}

export function createDefectPhotoZoom(root) {
  const viewport = root.querySelector('[data-photo-zoom-viewport]');
  const image = root.querySelector('[data-photo-zoom-image]');
  const error = root.querySelector('[data-photo-zoom-error]');
  const readout = root.querySelector('[data-photo-zoom-readout]');
  const resolution = root.querySelector('[data-photo-zoom-resolution]');
  const zoomInButton = root.querySelector('[data-photo-zoom-action="in"]');
  const zoomOutButton = root.querySelector('[data-photo-zoom-action="out"]');
  const resetButton = root.querySelector('[data-photo-zoom-action="reset"]');
  const minScale = 1;
  const maxScale = 6;
  const pointers = new Map();
  let scale = 1;
  let x = 0;
  let y = 0;
  let gesture = null;

  const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));

  function apply() {
    const limitX = Math.max(0, (image.offsetWidth * scale - viewport.clientWidth) / 2);
    const limitY = Math.max(0, (image.offsetHeight * scale - viewport.clientHeight) / 2);
    x = clamp(x, -limitX, limitX);
    y = clamp(y, -limitY, limitY);
    image.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
    viewport.dataset.zoomScale = scale.toFixed(3);
    viewport.dataset.panX = x.toFixed(2);
    viewport.dataset.panY = y.toFixed(2);
    viewport.classList.toggle('is-zoomed', scale > 1);
    readout.textContent = `${Math.round(scale * 100)}%`;
    zoomInButton.disabled = scale >= maxScale;
    zoomOutButton.disabled = scale <= minScale;
    resetButton.disabled = scale <= minScale && Math.abs(x) < 0.01 && Math.abs(y) < 0.01;
    if ([zoomInButton, zoomOutButton, resetButton].includes(document.activeElement) && document.activeElement.disabled) {
      viewport.focus({ preventScroll: true });
    }
  }

  function reset() {
    scale = minScale;
    x = 0;
    y = 0;
    gesture = null;
    apply();
  }

  function zoomTo(nextScale, anchorX = 0, anchorY = 0) {
    const next = clamp(nextScale, minScale, maxScale);
    const ratio = next / scale;
    x = anchorX - (anchorX - x) * ratio;
    y = anchorY - (anchorY - y) * ratio;
    scale = next;
    apply();
  }

  function updateResolution() {
    resolution.textContent = image.naturalWidth
      ? `原图 ${image.naturalWidth} × ${image.naturalHeight} px · 最高 600%`
      : '读取原图尺寸…';
  }

  function onImageLoad() {
    image.hidden = false;
    error.hidden = true;
    reset();
    updateResolution();
  }

  function onImageError() {
    image.hidden = true;
    error.hidden = false;
    resolution.textContent = '原图加载失败';
    reset();
  }

  function localPoint(event) {
    const rect = viewport.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function onPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const point = localPoint(event);
    pointers.set(event.pointerId, point);
    viewport.setPointerCapture(event.pointerId);
    viewport.classList.add('is-interacting');
    if (pointers.size === 1) {
      gesture = { type: 'pan', pointerId: event.pointerId, startX: point.x, startY: point.y, originX: x, originY: y };
    } else if (pointers.size === 2) {
      const [first, second] = [...pointers.values()];
      gesture = {
        type: 'pinch',
        distance: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y)),
        centerX: (first.x + second.x) / 2 - viewport.clientWidth / 2,
        centerY: (first.y + second.y) / 2 - viewport.clientHeight / 2,
        scale,
        originX: x,
        originY: y
      };
    }
  }

  function onPointerMove(event) {
    if (!pointers.has(event.pointerId)) return;
    const point = localPoint(event);
    pointers.set(event.pointerId, point);
    if (pointers.size >= 2 && gesture?.type === 'pinch') {
      const [first, second] = [...pointers.values()];
      const distance = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y));
      const nextScale = clamp(gesture.scale * distance / gesture.distance, minScale, maxScale);
      const ratio = nextScale / gesture.scale;
      x = gesture.centerX - (gesture.centerX - gesture.originX) * ratio;
      y = gesture.centerY - (gesture.centerY - gesture.originY) * ratio;
      scale = nextScale;
      apply();
    } else if (gesture?.type === 'pan' && gesture.pointerId === event.pointerId) {
      x = gesture.originX + point.x - gesture.startX;
      y = gesture.originY + point.y - gesture.startY;
      apply();
    }
  }

  function onPointerUp(event) {
    if (!pointers.has(event.pointerId)) return;
    pointers.delete(event.pointerId);
    if (viewport.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId);
    if (pointers.size === 1) {
      const [pointerId, point] = [...pointers.entries()][0];
      gesture = { type: 'pan', pointerId, startX: point.x, startY: point.y, originX: x, originY: y };
    } else if (pointers.size === 0) {
      gesture = null;
      viewport.classList.remove('is-interacting');
    }
  }

  function onWheel(event) {
    event.preventDefault();
    const point = localPoint(event);
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
    const delta = clamp(event.deltaY * unit, -240, 240);
    zoomTo(scale * Math.exp(-delta * 0.0015), point.x - viewport.clientWidth / 2, point.y - viewport.clientHeight / 2);
  }

  function onDoubleClick(event) {
    const point = localPoint(event);
    zoomTo(scale > 1 ? minScale : 2.5, point.x - viewport.clientWidth / 2, point.y - viewport.clientHeight / 2);
  }

  function onKeyDown(event) {
    if (['+', '=', '-', '0', 'Home', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      if (event.key === '+' || event.key === '=') zoomTo(scale * 1.25);
      else if (event.key === '-') zoomTo(scale / 1.25);
      else if (event.key === '0' || event.key === 'Home') reset();
      else {
        const step = 36;
        if (event.key === 'ArrowLeft') x += step;
        if (event.key === 'ArrowRight') x -= step;
        if (event.key === 'ArrowUp') y += step;
        if (event.key === 'ArrowDown') y -= step;
        apply();
      }
    }
  }

  function onClick(event) {
    const action = event.target.closest('[data-photo-zoom-action]')?.dataset.photoZoomAction;
    if (action === 'in') zoomTo(scale * 1.25);
    else if (action === 'out') zoomTo(scale / 1.25);
    else if (action === 'reset') reset();
  }

  image.addEventListener('load', onImageLoad);
  image.addEventListener('error', onImageError);
  viewport.addEventListener('pointerdown', onPointerDown);
  viewport.addEventListener('pointermove', onPointerMove);
  viewport.addEventListener('pointerup', onPointerUp);
  viewport.addEventListener('pointercancel', onPointerUp);
  viewport.addEventListener('wheel', onWheel, { passive: false });
  viewport.addEventListener('dblclick', onDoubleClick);
  viewport.addEventListener('keydown', onKeyDown);
  root.addEventListener('click', onClick);
  const resizeObserver = new ResizeObserver(apply);
  resizeObserver.observe(viewport);
  if (image.complete && image.naturalWidth) onImageLoad();
  else apply();

  return {
    reset,
    zoomIn: () => zoomTo(scale * 1.25),
    zoomOut: () => zoomTo(scale / 1.25),
    getState: () => ({ scale, x, y }),
    destroy() {
      resizeObserver.disconnect();
      image.removeEventListener('load', onImageLoad);
      image.removeEventListener('error', onImageError);
      viewport.removeEventListener('pointerdown', onPointerDown);
      viewport.removeEventListener('pointermove', onPointerMove);
      viewport.removeEventListener('pointerup', onPointerUp);
      viewport.removeEventListener('pointercancel', onPointerUp);
      viewport.removeEventListener('wheel', onWheel);
      viewport.removeEventListener('dblclick', onDoubleClick);
      viewport.removeEventListener('keydown', onKeyDown);
      root.removeEventListener('click', onClick);
      pointers.clear();
    }
  };
}
