// UEG // CN171-11 微颗粒 3D 参数化逐块拼装引擎 (v4.0 - 45 独立文件专用引擎)
(function () {
  const DATA = window.STEP_DATA;
  if (!DATA) return;

  // 1 stud = 0.8 世界单位；1 plate 层高 = 0.42 世界单位
  const U = 0.8;
  const H = 0.42;

  // 标准积木颜色调色板
  const PALETTE = {
    darkGrey:  { hex: 0x4b5565, css: "#4b5565", name: "深灰" },
    midGrey:   { hex: 0x64748b, css: "#64748b", name: "中灰" },
    lightGrey: { hex: 0x94a3b8, css: "#94a3b8", name: "浅灰" },
    black:     { hex: 0x1d232e, css: "#1d232e", name: "纯黑" },
    tan:       { hex: 0xb98543, css: "#b98543", name: "棕黄" },
    darkTan:   { hex: 0x855a28, css: "#855a28", name: "深棕" },
    white:     { hex: 0xeef2f6, css: "#eef2f6", name: "白色" },
    red:       { hex: 0xdc2626, css: "#dc2626", name: "正红" },
    silver:    { hex: 0xa8b5c4, css: "#a8b5c4", name: "金属银" },
    transBlue: { hex: 0x38bdf8, css: "#38bdf8", name: "透明青", trans: true },
    gold:      { hex: 0xc99746, css: "#c99746", name: "棕金" },
    sticker:   { hex: 0xf59e0b, css: "#f59e0b", name: "贴纸" }
  };

  const SHAPE_NAMES = {
    plate: "平板",
    brick: "加厚高砖",
    tile: "光面砖(无凸点)",
    slope: "斜坡砖",
    inv_slope: "倒斜坡砖(底面斜角)",
    corner: "L形缺角板",
    t_plate: "T形/凹口板",
    step_brick: "阶梯角砖",
    snot: "侧凸点转接砖",
    curve: "弧形斜坡砖",
    axle_holder: "带孔轮轴座",
    axle: "长车轴",
    wheel: "重型宽胎+轮毂",
    turntable: "圆形旋转转盘",
    cylinder_rod: "白色球头液压连杆",
    hook: "重型吊钩砖",
    sticker: "编号/警示贴纸"
  };

  let scene, camera, renderer, controls, raycaster, mouse;
  let baseGroup, stepGroup, guideLinesGroup;
  let placedRecords = []; // { id, part, meshGrp, microIdx, origPos }
  let baseRecords = [];   // { part, grp, origPos }
  let interactiveMeshes = [];
  let activeMicro = 0; // 0 .. DATA.microSteps.length - 1
  let baseMode = "dim"; // "normal" | "dim" | "hide"
  let ghostPrevMicro = false;
  let layerSplit = 0; // 0 .. 1 垂直分层展开比例（默认 0 严丝合缝，拉大即可像原图一样分层 + 显示红色对位线！）
  let animStart = 0;
  let camGoal = null, targetGoal = null;
  const thumbCache = new Map(); // specKey -> dataURL (真实 3D 渲染零件缩略图)

  function getSpecKey(p) {
    return `${p.color || "darkGrey"}|${p.type || "plate"}|${p.w || 1}|${p.d || 1}|${p.h || ""}|${p.stickerText || ""}`;
  }

  // 使用与主视口完全一致的 buildBrickGeometry 离屏拍摄每一种零件的 3D 等轴测缩略图
  function generatePartThumbnails() {
    if (typeof THREE === "undefined") return;
    const size = 112;
    const offCanvas = document.createElement("canvas");
    offCanvas.width = size; offCanvas.height = size;
    const offRenderer = new THREE.WebGLRenderer({ canvas: offCanvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    offRenderer.setSize(size, size, false);
    offRenderer.setClearColor(0x000000, 0);

    const offScene = new THREE.Scene();
    offScene.add(new THREE.HemisphereLight(0xf0f9ff, 0x1e293b, 1.35));
    const dl1 = new THREE.DirectionalLight(0xffffff, 1.15);
    dl1.position.set(12, 20, 14);
    offScene.add(dl1);
    const dl2 = new THREE.DirectionalLight(0x7dd3fc, 0.45);
    dl2.position.set(-12, 6, -10);
    offScene.add(dl2);

    const ortho = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 100);
    ortho.position.set(14, 12.5, 14);
    ortho.lookAt(0, 0, 0);

    const allSpecs = [];
    const seen = new Set();
    [...(DATA.bom || []), ...(DATA.placements || [])].forEach(item => {
      const k = getSpecKey(item);
      if (!seen.has(k)) { seen.add(k); allSpecs.push({ k, item }); }
    });

    allSpecs.forEach(({ k, item }) => {
      const { grp } = buildBrickGeometry({ ...item, rot: 0 });
      const box = new THREE.Box3().setFromObject(grp);
      const center = new THREE.Vector3();
      const sz = new THREE.Vector3();
      box.getCenter(center);
      box.getSize(sz);
      grp.position.sub(center);

      const maxDim = Math.max(sz.x, sz.y, sz.z, 0.8);
      const half = maxDim * 0.78;
      ortho.left = -half; ortho.right = half;
      ortho.top = half; ortho.bottom = -half;
      ortho.updateProjectionMatrix();

      offScene.add(grp);
      offRenderer.render(offScene, ortho);
      thumbCache.set(k, offCanvas.toDataURL("image/png"));
      offScene.remove(grp);
    });

    offRenderer.dispose();
    if (typeof offRenderer.forceContextLoss === "function") offRenderer.forceContextLoss();
  }

  const studGeo = new THREE.CylinderGeometry(U * 0.27, U * 0.27, 0.11, 12);
  const sideStudGeo = new THREE.CylinderGeometry(U * 0.24, U * 0.24, 0.14, 10);

  function makeMaterial(colorKey, isStickerText) {
    const c = PALETTE[colorKey] || PALETTE.darkGrey;
    if (isStickerText) {
      const cv = document.createElement("canvas");
      cv.width = 256; cv.height = 128;
      const ctx = cv.getContext("2d");
      ctx.fillStyle = "#c2883a"; ctx.fillRect(0, 0, 256, 128);
      ctx.fillStyle = "#111827"; ctx.fillRect(8, 12, 240, 104);
      ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 6; ctx.strokeRect(8, 12, 240, 104);
      ctx.fillStyle = "#fbbf24"; ctx.font = "bold 36px monospace";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(isStickerText, 128, 66);
      const tex = new THREE.CanvasTexture(cv);
      return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.35, metalness: 0.1 });
    }
    return new THREE.MeshStandardMaterial({
      color: c.hex,
      roughness: colorKey === "silver" || colorKey === "gold" ? 0.26 : 0.40,
      metalness: colorKey === "silver" || colorKey === "gold" ? 0.55 : 0.16,
      transparent: !!c.trans,
      opacity: c.trans ? 0.74 : 1.0
    });
  }

  function addEdges(grp, geo) {
    const edges = new THREE.EdgesGeometry(geo, 18);
    const norm = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: 0x03070e, transparent: true, opacity: 0.62 })
    );
    norm.userData.isEdgeNorm = true;
    grp.add(norm);

    const hl = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: 0x00d4ff, transparent: true, opacity: 1.0 })
    );
    hl.scale.set(1.02, 1.05, 1.02);
    hl.visible = false;
    hl.userData.isEdgeHl = true;
    grp.add(hl);
  }

  function addStudGrid(grp, mat, wStuds, dStuds, topY, maskFn) {
    const w = wStuds * U, d = dStuds * U;
    for (let ix = 0; ix < wStuds; ix++) {
      for (let iz = 0; iz < dStuds; iz++) {
        if (maskFn && !maskFn(ix, iz)) continue;
        const s = new THREE.Mesh(studGeo, mat);
        s.position.set(-w / 2 + U * (ix + 0.5), topY + 0.05, -d / 2 + U * (iz + 0.5));
        s.castShadow = true;
        grp.add(s);
      }
    }
  }

  // 参数化生成 16 种真实微颗粒积木几何体！
  function buildBrickGeometry(p) {
    const type = p.type || "plate";
    const rot = (p.rot || 0) % 4;
    // 注意：w, d 是未旋转时的规格，这里在局部空间创建，外部再统一绕 Y 旋转 rot*90°
    const sw = p.w || 1;
    const sd = p.d || 1;
    const hUnit = p.h || (type === "brick" || type === "snot" || type === "axle_holder" || type === "step_brick" ? 2 : 1);
    const bh = (type === "sticker" ? 0.12 : hUnit * H) - 0.03;
    const bw = sw * U - 0.075;
    const bd = sd * U - 0.075;

    const grp = new THREE.Group();
    const mat = makeMaterial(p.color || "darkGrey", p.stickerText);

    const tagMesh = (m) => {
      m.castShadow = true; m.receiveShadow = true;
      m.userData.baseColor = (PALETTE[p.color] || PALETTE.darkGrey).hex;
      m.userData.baseTrans = !!(PALETTE[p.color] && PALETTE[p.color].trans);
      m.userData.baseOp = m.userData.baseTrans ? 0.74 : 1.0;
      return m;
    };

    if (type === "corner") {
      // 真实 3 格 L 形缺角砖（缺局部右上象限，分别对两段实体建边线，绝不在缺角画假外框！）
      const hw = Math.max(1, Math.floor(sw / 2));
      const hd = Math.max(1, Math.floor(sd / 2));
      const g1 = new THREE.BoxGeometry(sw * U - 0.06, bh, hd * U - 0.06);
      const m1 = tagMesh(new THREE.Mesh(g1, mat));
      m1.position.set(0, 0, -(sd - hd) * U / 2);
      grp.add(m1);
      const g1Grp = new THREE.Group(); g1Grp.position.copy(m1.position); addEdges(g1Grp, g1); grp.add(g1Grp);

      const g2 = new THREE.BoxGeometry(hw * U - 0.06, bh, (sd - hd) * U - 0.06);
      const m2 = tagMesh(new THREE.Mesh(g2, mat));
      m2.position.set(-(sw - hw) * U / 2, 0, hd * U / 2);
      grp.add(m2);
      const g2Grp = new THREE.Group(); g2Grp.position.copy(m2.position); addEdges(g2Grp, g2); grp.add(g2Grp);

      addStudGrid(grp, mat, sw, sd, bh / 2, (ix, iz) => !(ix >= hw && iz >= hd));
    } else if (type === "t_plate" && sw === 3 && sd === 2) {
      // 真实 4 格 T 形板（保留 (0,0),(1,0),(2,0) 横条 + (1,1) 凸舌，真正挖掉两侧缺口防穿模！）
      const gBar = new THREE.BoxGeometry(3 * U - 0.06, bh, 1 * U - 0.06);
      const mBar = tagMesh(new THREE.Mesh(gBar, mat));
      mBar.position.set(0, 0, -0.5 * U);
      grp.add(mBar);
      const barE = new THREE.Group(); barE.position.copy(mBar.position); addEdges(barE, gBar); grp.add(barE);

      const gTab = new THREE.BoxGeometry(1 * U - 0.06, bh, 1 * U - 0.06);
      const mTab = tagMesh(new THREE.Mesh(gTab, mat));
      mTab.position.set(0, 0, 0.5 * U);
      grp.add(mTab);
      const tabE = new THREE.Group(); tabE.position.copy(mTab.position); addEdges(tabE, gTab); grp.add(tabE);

      addStudGrid(grp, mat, 3, 2, bh / 2, (ix, iz) => !(iz === 1 && (ix === 0 || ix === 2)));
    } else if (type === "slope" || type === "curve") {
      // 光面正斜坡砖（如第 1 步车头 1×2 棕黄斜坡：无顶凸点、完整斜面直达顶部后缘！）
      const shape = new THREE.Shape();
      const halfD = bd / 2, halfH = bh / 2;
      const topRidge = Math.min(bd * 0.16, U * 0.28);
      shape.moveTo(-halfD, -halfH);
      shape.lineTo(halfD, -halfH);
      shape.lineTo(halfD, -halfH + bh * 0.22);
      if (type === "curve") {
        shape.quadraticCurveTo(0, halfH * 1.06, -halfD + topRidge, halfH);
      } else {
        shape.lineTo(-halfD + topRidge, halfH);
      }
      shape.lineTo(-halfD, halfH);
      shape.closePath();
      const extrude = new THREE.ExtrudeGeometry(shape, { depth: bw, bevelEnabled: false });
      extrude.center();
      extrude.rotateY(Math.PI / 2);
      const m = tagMesh(new THREE.Mesh(extrude, mat));
      grp.add(m);
      addEdges(grp, extrude);
    } else if (type === "inv_slope") {
      // 倒斜坡砖：顶面完整平整+凸点，底面后半支撑、前半45°上收倒角
      const shape = new THREE.Shape();
      const halfD = bd / 2, halfH = bh / 2;
      const baseFoot = Math.min(bd * 0.48, U * 0.95);
      shape.moveTo(-halfD, halfH);
      shape.lineTo(halfD, halfH);
      shape.lineTo(halfD, halfH - bh * 0.30);
      shape.lineTo(-halfD + baseFoot, -halfH);
      shape.lineTo(-halfD, -halfH);
      shape.closePath();
      const extrude = new THREE.ExtrudeGeometry(shape, { depth: bw, bevelEnabled: false });
      extrude.center();
      extrude.rotateY(Math.PI / 2);
      const m = tagMesh(new THREE.Mesh(extrude, mat));
      grp.add(m);
      addEdges(grp, extrude);
      addStudGrid(grp, mat, sw, sd, bh / 2);
    } else if (type === "step_brick") {
      // 倒阶梯+倒斜坡角砖（对应红框内 x4 棕黄 / x1 深灰 / x8 深灰 2×2）：
      // 顶部两级台阶各带凸点，底部外侧 45° 倒斜切！
      const shape = new THREE.Shape();
      const halfD = bd / 2, halfH = bh / 2;
      shape.moveTo(-halfD, -halfH);
      shape.lineTo(0, -halfH);
      shape.lineTo(halfD, -halfH + bh * 0.42);
      shape.lineTo(halfD, 0);
      shape.lineTo(0, 0);
      shape.lineTo(0, halfH);
      shape.lineTo(-halfD, halfH);
      shape.closePath();
      const extrude = new THREE.ExtrudeGeometry(shape, { depth: bw, bevelEnabled: false });
      extrude.center();
      extrude.rotateY(Math.PI / 2);
      const m = tagMesh(new THREE.Mesh(extrude, mat));
      grp.add(m);
      addEdges(grp, extrude);
      // 上级台阶凸点（后半 +U/2）+ 下级台阶凸点（前半 -U/2），严格对齐网格凸点中心！
      for (let ix = 0; ix < sw; ix++) {
        const px = -sw * U / 2 + U * (ix + 0.5);
        const sTop = new THREE.Mesh(studGeo, mat);
        sTop.position.set(px, halfH + 0.05, U * 0.5);
        grp.add(sTop);
        const sLow = new THREE.Mesh(studGeo, mat);
        sLow.position.set(px, 0.05, -U * 0.5);
        grp.add(sLow);
      }
    } else if (type === "wheel") {
      // 重型橡胶宽胎 + 棕金轮毂
      const r = (sw * U) * 0.48;
      const thick = sd * U * 0.88;
      const tireGeo = new THREE.CylinderGeometry(r, r, thick, 24);
      tireGeo.rotateX(Math.PI / 2);
      const tireMat = makeMaterial("black");
      const mTire = tagMesh(new THREE.Mesh(tireGeo, tireMat));
      grp.add(mTire);
      addEdges(grp, tireGeo);

      const rimGeo = new THREE.CylinderGeometry(r * 0.58, r * 0.58, thick * 1.04, 16);
      rimGeo.rotateX(Math.PI / 2);
      const rimMat = makeMaterial("gold");
      const mRim = tagMesh(new THREE.Mesh(rimGeo, rimMat));
      mRim.userData.baseColor = PALETTE.gold.hex;
      grp.add(mRim);
    } else if (type === "axle") {
      const len = Math.max(sw, sd) * U;
      const axGeo = new THREE.CylinderGeometry(U * 0.18, U * 0.18, len, 12);
      if (sw >= sd) axGeo.rotateZ(Math.PI / 2); else axGeo.rotateX(Math.PI / 2);
      const mAx = tagMesh(new THREE.Mesh(axGeo, mat));
      grp.add(mAx);
      addEdges(grp, axGeo);
    } else if (type === "turntable") {
      const r = Math.min(sw, sd) * U * 0.48;
      const baseG = new THREE.BoxGeometry(bw, bh * 0.45, bd);
      const mB = tagMesh(new THREE.Mesh(baseG, mat)); mB.position.y = -bh * 0.25;
      grp.add(mB);
      const cylG = new THREE.CylinderGeometry(r, r, bh * 0.6, 24);
      const mC = tagMesh(new THREE.Mesh(cylG, mat)); mC.position.y = bh * 0.22;
      grp.add(mC);
      addEdges(grp, cylG);
      addStudGrid(grp, mat, sw, sd, bh / 2, (ix, iz) => {
        const dx = ix - (sw - 1) / 2, dz = iz - (sd - 1) / 2;
        return Math.hypot(dx, dz) < sw * 0.42;
      });
    } else if (type === "cylinder_rod") {
      const len = Math.max(sw, sd) * U;
      const rodG = new THREE.CylinderGeometry(U * 0.2, U * 0.2, len, 12);
      rodG.rotateX(Math.PI / 2);
      const mR = tagMesh(new THREE.Mesh(rodG, mat));
      grp.add(mR);
      const bG = new THREE.SphereGeometry(U * 0.34, 12, 12);
      const b1 = tagMesh(new THREE.Mesh(bG, mat)); b1.position.z = -len / 2;
      const b2 = tagMesh(new THREE.Mesh(bG, mat)); b2.position.z =  len / 2;
      grp.add(b1, b2);
      addEdges(grp, rodG);
    } else {
      // plate / brick / tile / snot / t_plate / axle_holder / hook / sticker
      const boxG = new THREE.BoxGeometry(bw, bh, bd);
      const m = tagMesh(new THREE.Mesh(boxG, mat));
      grp.add(m);
      addEdges(grp, boxG);

      if (type !== "tile" && type !== "sticker") {
        const mask = type === "t_plate"
          ? (ix, iz) => !(iz === sd - 1 && (ix === 0 || ix === sw - 1) && sw >= 3)
          : null;
        addStudGrid(grp, mat, sw, sd, bh / 2, mask);
      }
      if (type === "snot") {
        const ss = tagMesh(new THREE.Mesh(sideStudGeo, mat));
        ss.rotation.x = Math.PI / 2;
        ss.position.set(0, 0, bd / 2 + 0.07);
        grp.add(ss);
      }
      if (type === "axle_holder") {
        const holeG = new THREE.CylinderGeometry(U * 0.24, U * 0.24, bw + 0.06, 12);
        holeG.rotateZ(Math.PI / 2);
        const holeM = new THREE.MeshBasicMaterial({ color: 0x050911 });
        const hm = new THREE.Mesh(holeG, holeM);
        grp.add(hm);
      }
    }

    // 旋转局部朝向，并计算中心点落在网格 (x, z, layer) 上
    grp.rotation.y = -rot * (Math.PI / 2);
    return { grp, bh, hUnit, effW: rot % 2 === 1 ? sd : sw, effD: rot % 2 === 1 ? sw : sd };
  }

  // 计算网格坐标对应的 3D 世界坐标（使中心居中于舞台原点）
  function gridToWorld(p, effW, effD, hUnit) {
    const gw = DATA.gridSize ? DATA.gridSize.w : 14;
    const gd = DATA.gridSize ? DATA.gridSize.d : 34;
    const cx = (p.x + effW / 2 - gw / 2) * U;
    const cz = (p.z + effD / 2 - gd / 2) * U;
    const cy = (p.layer + hUnit / 2) * H;
    return new THREE.Vector3(cx, cy, cz);
  }

  function styleBrick(grp, state, pulse = 0) {
    grp.traverse(c => {
      if (c.userData.isEdgeHl) {
        c.visible = (state === "active");
        if (c.material) c.material.opacity = 0.72 + pulse * 0.28;
        return;
      }
      if (c.userData.isEdgeNorm) {
        c.visible = (state !== "ghost" && state !== "base_dim");
        return;
      }
      if (!c.isMesh || !c.material || c.userData.baseColor === undefined) return;
      const m = c.material;
      if (state === "active") {
        m.transparent = !!c.userData.baseTrans;
        m.opacity = c.userData.baseOp;
        m.color.setHex(c.userData.baseColor);
        if (m.emissive) {
          // 绝不把深灰/棕黄积木染成天蓝色！仅保留极微弱暖白提亮，全靠青色霓虹外边框高亮！
          m.emissive.setHex(0xffffff);
          m.emissiveIntensity = 0.03 + pulse * 0.04;
        }
      } else if (state === "ghost" || state === "base_dim") {
        m.transparent = true;
        m.opacity = state === "base_dim" ? 0.24 : 0.28;
        m.color.setHex(c.userData.baseColor);
        if (m.emissive) m.emissiveIntensity = 0;
      } else {
        m.transparent = !!c.userData.baseTrans;
        m.opacity = c.userData.baseOp;
        m.color.setHex(c.userData.baseColor);
        if (m.emissive) m.emissiveIntensity = 0;
      }
    });
  }

  function createLabelSprite(text, color) {
    const cv = document.createElement("canvas");
    cv.width = 256; cv.height = 64;
    const ctx = cv.getContext("2d");
    ctx.fillStyle = "rgba(4, 10, 20, 0.85)";
    ctx.strokeStyle = color; ctx.lineWidth = 3;
    ctx.strokeRect(6, 8, 244, 48);
    ctx.fillRect(6, 8, 244, 48);
    ctx.fillStyle = color;
    ctx.font = "bold 24px monospace";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(text, 128, 33);
    const tex = new THREE.CanvasTexture(cv);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
    sp.scale.set(4.6, 1.15, 1);
    return sp;
  }

  function init3D() {
    const canvas = document.getElementById("canvas3d");
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(40, 1, 0.1, 300);

    const gw = (DATA.gridSize ? DATA.gridSize.w : 14) * U;
    const gd = (DATA.gridSize ? DATA.gridSize.d : 34) * U;
    const dist = Math.max(gw, gd) * 0.95 + 8;
    const flipY = DATA.flipBottom ? -dist * 0.72 : dist * 0.78;
    camera.position.set(dist * 0.78, flipY, dist * 0.78);

    const isTouchTablet = ("ontouchstart" in window) || navigator.maxTouchPoints > 0;
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isTouchTablet ? 1.5 : 2));
    renderer.shadowMap.enabled = !isTouchTablet;

    controls = new THREE.OrbitControls(camera, canvas);
    controls.enableDamping = true; controls.dampingFactor = 0.08;
    controls.minDistance = 4; controls.maxDistance = 95;

    scene.add(new THREE.HemisphereLight(0xe0f2fe, 0x0f172a, 1.15));
    const d1 = new THREE.DirectionalLight(0xffffff, 1.15);
    d1.position.set(22, 36, 24); d1.castShadow = true; scene.add(d1);
    const d2 = new THREE.DirectionalLight(0x00d4ff, 0.55);
    d2.position.set(-22, -16, -20); scene.add(d2);

    // 1:1 凸点对齐全息网格
    const maxCells = Math.max(DATA.gridSize ? DATA.gridSize.w : 16, DATA.gridSize ? DATA.gridSize.d : 36) + 6;
    const grid = new THREE.GridHelper(maxCells * U, maxCells, 0x00d4ff, 0x16263d);
    grid.material.transparent = true; grid.material.opacity = 0.32;
    grid.position.y = -0.02;
    scene.add(grid);

    // 空间方位悬浮标牌
    const zHalf = gd / 2 + 2.2, xHalf = gw / 2 + 2.4;
    const fSp = createLabelSprite(DATA.frontLabel || "▲ FRONT 前端", "#00d4ff");
    fSp.position.set(0, 0.6, -zHalf); scene.add(fSp);
    const rSp = createLabelSprite(DATA.rearLabel || "REAR 后端 ▼", "#f59e0b");
    rSp.position.set(0, 0.6, zHalf); scene.add(rSp);
    const lSp = createLabelSprite("L 左", "#8ca3bf"); lSp.position.set(-xHalf, 0.4, 0); scene.add(lSp);
    const riSp = createLabelSprite("右 R", "#8ca3bf"); riSp.position.set(xHalf, 0.4, 0); scene.add(riSp);

    baseGroup = new THREE.Group();
    stepGroup = new THREE.Group();
    guideLinesGroup = new THREE.Group();
    scene.add(baseGroup);
    scene.add(stepGroup);
    scene.add(guideLinesGroup);

    // 1) 构建前序步骤底座（若有）
    if (Array.isArray(DATA.basePlacements)) {
      DATA.basePlacements.forEach(bp => {
        const { grp, hUnit, effW, effD } = buildBrickGeometry(bp);
        const pos = gridToWorld(bp, effW, effD, hUnit);
        grp.position.copy(pos);
        baseGroup.add(grp);
        baseRecords.push({ part: bp, grp, origPos: pos, effW, effD, hUnit });
      });
    }

    // 2) 构建本步每一颗真实积木，并绑定到对应的 microStep
    const idToMicro = new Map();
    DATA.microSteps.forEach((ms, mIdx) => {
      (ms.placeIds || []).forEach(pid => idToMicro.set(pid, mIdx));
    });

    DATA.placements.forEach(p => {
      const mIdx = idToMicro.has(p.id) ? idToMicro.get(p.id) : 0;
      const { grp, hUnit, effW, effD } = buildBrickGeometry(p);
      const pos = gridToWorld(p, effW, effD, hUnit);
      grp.position.copy(pos);
      stepGroup.add(grp);

      const rec = { id: p.id, part: p, grp, microIdx: mIdx, origPos: pos, effW, effD, hUnit };
      placedRecords.push(rec);

      const cName = (PALETTE[p.color] || PALETTE.darkGrey).name;
      const sName = SHAPE_NAMES[p.type || "plate"] || "积木";
      const label = `${cName} ${p.w}×${p.d} ${sName}`;
      const coordInfo = `坐标: 列 X=${p.x + 1}..${p.x + effW}, 行 Z=${p.z + 1}..${p.z + effD}, 层 L=${p.layer}`;

      grp.traverse(ch => {
        if (ch.isMesh && ch.userData.baseColor !== undefined) {
          ch.userData.tipTitle = label;
          ch.userData.tipSub = `${coordInfo} · 第 ${mIdx + 1} 小步`;
          interactiveMeshes.push(ch);
        }
      });
    });

    // 悬停查规格与坐标
    raycaster = new THREE.Raycaster();
    mouse = new THREE.Vector2(-99, -99);
    const tip = document.getElementById("brickTooltip");
    canvas.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      const rect = canvas.getBoundingClientRect();
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(mouse, camera);
      const vis = interactiveMeshes.filter(m => {
        let cur = m; while (cur) { if (!cur.visible) return false; cur = cur.parent; } return true;
      });
      const hits = raycaster.intersectObjects(vis, false);
      if (hits.length > 0 && hits[0].object.userData.tipTitle) {
        tip.innerHTML = `<strong>🧱 ${hits[0].object.userData.tipTitle}</strong><span>${hits[0].object.userData.tipSub}</span>`;
        tip.style.left = (e.clientX - rect.left + 14) + "px";
        tip.style.top = (e.clientY - rect.top + 14) + "px";
        tip.style.display = "block";
      } else {
        tip.style.display = "none";
      }
    });
    canvas.addEventListener("pointerleave", () => { tip.style.display = "none"; });

    resize3D();
    window.addEventListener("resize", () => { resize3D(); draw2DRadar(); });
    requestAnimationFrame(loop);
  }

  function resize3D() {
    if (!renderer) return;
    const box = document.getElementById("stage3d");
    const w = box.clientWidth, h = box.clientHeight;
    if (w < 10 || h < 10) return;
    camera.aspect = w / h; camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }

  // 绘制右侧 2D 俯视网格定位雷达图（直接看第几行第几列放哪块砖！）
  function draw2DRadar() {
    const cv = document.getElementById("gridMapCanvas");
    if (!cv) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = cv.clientWidth, ch = cv.clientHeight;
    cv.width = cw * dpr; cv.height = ch * dpr;
    const ctx = cv.getContext("2d");
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cw, ch);

    const gw = DATA.gridSize ? DATA.gridSize.w : 14;
    const gd = DATA.gridSize ? DATA.gridSize.d : 34;

    // 横向绘制：把长边 gd 横放，宽边 gw 竖放，最大化利用矩形画布！
    const padL = 26, padT = 20, padR = 12, padB = 14;
    const availW = cw - padL - padR;
    const availH = ch - padT - padB;
    const cell = Math.min(availW / gd, availH / gw);
    const ox = padL + (availW - gd * cell) / 2;
    const oy = padT + (availH - gw * cell) / 2;

    // 网格线与刻度（每 2 格标数字）
    ctx.strokeStyle = "rgba(0, 212, 255, 0.14)";
    ctx.lineWidth = 0.7;
    for (let z = 0; z <= gd; z++) {
      const px = ox + z * cell;
      ctx.beginPath(); ctx.moveTo(px, oy); ctx.lineTo(px, oy + gw * cell); ctx.stroke();
      if (z < gd && (z % 4 === 0 || gd <= 16)) {
        ctx.fillStyle = "#64748b"; ctx.font = "9px monospace"; ctx.textAlign = "center";
        ctx.fillText(z + 1, px + cell / 2, oy - 5);
      }
    }
    for (let x = 0; x <= gw; x++) {
      const py = oy + x * cell;
      ctx.beginPath(); ctx.moveTo(ox, py); ctx.lineTo(ox + gd * cell, py); ctx.stroke();
      if (x < gw && x % 2 === 0) {
        ctx.fillStyle = "#64748b"; ctx.font = "9px monospace"; ctx.textAlign = "right";
        ctx.fillText(x + 1, ox - 5, py + cell * 0.75);
      }
    }

    // 先画已放好的本步旧微步砖块（淡色）
    placedRecords.forEach(r => {
      if (r.microIdx >= activeMicro) return;
      const px = ox + r.part.z * cell;
      const py = oy + r.part.x * cell;
      const pw = r.effD * cell, ph = r.effW * cell;
      ctx.fillStyle = "rgba(100, 116, 139, 0.28)";
      ctx.fillRect(px + 0.5, py + 0.5, pw - 1, ph - 1);
      ctx.strokeStyle = "rgba(148, 163, 184, 0.38)";
      ctx.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);
    });

    // 再高亮画当前微步骤要放的砖块（亮青色发光框 + 真实砖色填充）
    placedRecords.forEach(r => {
      if (r.microIdx !== activeMicro) return;
      const px = ox + r.part.z * cell;
      const py = oy + r.part.x * cell;
      const pw = r.effD * cell, ph = r.effW * cell;
      const pal = PALETTE[r.part.color] || PALETTE.darkGrey;
      ctx.fillStyle = pal.css;
      ctx.fillRect(px + 1, py + 1, Math.max(2, pw - 2), Math.max(2, ph - 2));
      ctx.strokeStyle = "#00d4ff";
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 0.5, py + 0.5, Math.max(2, pw - 1), Math.max(2, ph - 1));
    });

    // 左端标 FRONT，右端标 REAR
    ctx.fillStyle = "#00d4ff"; ctx.font = "bold 10px sans-serif"; ctx.textAlign = "left";
    ctx.fillText("◀ 前", 3, oy + (gw * cell) / 2 + 3);
    ctx.fillStyle = "#f59e0b"; ctx.textAlign = "right";
    ctx.fillText("后 ▶", cw - 2, oy + (gw * cell) / 2 + 3);
  }

  // 根据当前分层展开量与当前小步，生成「红色垂直对位引导线 + 底部落点红圈靶心 + 向下箭头」
  const redLineMat = new THREE.LineBasicMaterial({ color: 0xff3b3b, transparent: true, opacity: 0.92 });
  const redRingGeo = new THREE.RingGeometry(U * 0.22, U * 0.36, 18);
  redRingGeo.rotateX(-Math.PI / 2);
  const redRingMat = new THREE.MeshBasicMaterial({ color: 0xff3b3b, side: THREE.DoubleSide, transparent: true, opacity: 0.92 });
  const redConeGeo = new THREE.ConeGeometry(U * 0.16, U * 0.34, 10);
  redConeGeo.rotateX(Math.PI); // 箭头朝下指向落点凸点
  const redConeMat = new THREE.MeshBasicMaterial({ color: 0xff3b3b });

  function getLayerOffset(layer) {
    // 每层垂直拉开最多 3.2 个单位（像原图上下两层悬浮那样清清楚楚！）
    return layer * layerSplit * 3.4;
  }

  function rebuildRedGuideLines() {
    if (!guideLinesGroup) return;
    while (guideLinesGroup.children.length > 0) {
      const ch = guideLinesGroup.children[0];
      if (ch.isLine && ch.geometry) ch.geometry.dispose();
      guideLinesGroup.remove(ch);
    }
    if (layerSplit <= 0.02) return;

    const gw = DATA.gridSize ? DATA.gridSize.w : 17;
    const gd = DATA.gridSize ? DATA.gridSize.d : 41;

    const emitPinLine = (cx, cz, botY, topY) => {
      if (botY - topY < 0.35) return;
      const wx = (cx + 0.5 - gw / 2) * U;
      const wz = (cz + 0.5 - gd / 2) * U;
      const pts = [new THREE.Vector3(wx, botY, wz), new THREE.Vector3(wx, topY, wz)];
      const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
      guideLinesGroup.add(new THREE.Line(lineGeo, redLineMat));

      const ring = new THREE.Mesh(redRingGeo, redRingMat);
      ring.position.set(wx, topY + 0.03, wz);
      guideLinesGroup.add(ring);

      const cone = new THREE.Mesh(redConeGeo, redConeMat);
      cone.position.set(wx, topY + 0.24, wz);
      guideLinesGroup.add(cone);
    };

    // 若配置了精准前/中/后核心对位锚点（如 Step 1 的 6 处核心红线），优先画出最清晰干练的 6 条红线！
    if (Array.isArray(DATA.guidePins) && DATA.guidePins.length > 0) {
      const anyUpperVis = placedRecords.some(r => r.grp.visible && r.part.layer >= 1);
      if (anyUpperVis) {
        const botY = 1 * H + getLayerOffset(1);
        const topY = 1 * H + getLayerOffset(0) + 0.08;
        DATA.guidePins.forEach(([cx, cz]) => emitPinLine(cx, cz, botY, topY));
        return;
      }
    }

    // 通用逻辑：按当前小步真实接点发射红线
    const lowerMap = new Map();
    const recordLower = (p, effW, effD, hUnit) => {
      const topL = p.layer + hUnit;
      const topY = topL * H + getLayerOffset(p.layer) + 0.08;
      for (let ix = 0; ix < effW; ix++) {
        for (let iz = 0; iz < effD; iz++) {
          const k = `${p.x + ix},${p.z + iz}`;
          const prev = lowerMap.get(k);
          if (!prev || topL > prev.topL) lowerMap.set(k, { topL, topY });
        }
      }
    };

    const visibleActive = placedRecords.filter(r => r.grp.visible && r.microIdx === activeMicro);
    const visiblePrev = placedRecords.filter(r => r.grp.visible && r.microIdx < activeMicro);

    baseRecords.forEach(b => { if (baseGroup.visible) recordLower(b.part, b.effW, b.effD, b.hUnit); });
    visiblePrev.forEach(r => recordLower(r.part, r.effW, r.effD, r.hUnit));

    const targets = visibleActive.length > 0 ? visibleActive : visiblePrev;
    const drawnPins = new Set();

    targets.forEach(r => {
      const p = r.part;
      const botY = p.layer * H + getLayerOffset(p.layer);
      const corners = [
        [p.x, p.z],
        [p.x + r.effW - 1, p.z],
        [p.x, p.z + r.effD - 1],
        [p.x + r.effW - 1, p.z + r.effD - 1]
      ];
      let emitted = 0;
      for (const [cx, cz] of corners) {
        if (emitted >= 2 && r.effW * r.effD <= 6) break;
        const k = `${cx},${cz}`;
        if (drawnPins.has(k)) continue;
        const below = lowerMap.get(k);
        if (!below || below.topL > p.layer) continue;
        drawnPins.add(k);
        emitted++;
        emitPinLine(cx, cz, botY, below.topY);
      }
    });
  }

  function syncState(focusActive = true) {
    animStart = performance.now();

    // 底座可见性
    baseGroup.visible = (baseMode !== "hide");
    baseGroup.children.forEach(g => styleBrick(g, baseMode === "dim" ? "base_dim" : "normal"));

    // 本步各微步骤零件可见性与高亮
    const activePositions = [];
    placedRecords.forEach(r => {
      if (r.microIdx > activeMicro) {
        r.grp.visible = false;
      } else if (r.microIdx === activeMicro) {
        r.grp.visible = true;
        styleBrick(r.grp, "active", 1);
        activePositions.push(r.origPos.clone().add(new THREE.Vector3(0, getLayerOffset(r.part.layer), 0)));
      } else {
        r.grp.visible = true;
        styleBrick(r.grp, ghostPrevMicro ? "ghost" : "normal", 0);
      }
    });

    // 相机平滑对焦当前微步骤的积木中心
    if (focusActive && activePositions.length > 0 && controls) {
      const center = new THREE.Vector3();
      activePositions.forEach(v => center.add(v));
      center.divideScalar(activePositions.length);
      targetGoal = center;
    }

    rebuildRedGuideLines();
    renderBOM();
    renderGuide();
    draw2DRadar();
  }

  function loop() {
    requestAnimationFrame(loop);
    const now = performance.now();
    const dt = Math.min((now - animStart) / 480, 1);
    const ease = 1 - Math.pow(1 - dt, 3);
    const pulse = 0.5 + 0.5 * Math.sin(now * 0.006);

    baseRecords.forEach(b => {
      b.grp.position.set(b.origPos.x, b.origPos.y + getLayerOffset(b.part.layer), b.origPos.z);
    });

    placedRecords.forEach(r => {
      if (!r.grp.visible) return;
      const splitY = getLayerOffset(r.part.layer);
      if (r.microIdx === activeMicro) {
        const dropOffset = (1 - ease) * (DATA.flipBottom ? -3.2 : 3.2);
        r.grp.position.set(r.origPos.x, r.origPos.y + splitY + dropOffset, r.origPos.z);
        styleBrick(r.grp, "active", pulse);
      } else {
        r.grp.position.set(r.origPos.x, r.origPos.y + splitY, r.origPos.z);
      }
    });

    if (targetGoal) {
      controls.target.lerp(targetGoal, 0.1);
      if (controls.target.distanceTo(targetGoal) < 0.03) targetGoal = null;
    }
    if (camGoal) {
      camera.position.lerp(camGoal, 0.09);
      if (camera.position.distanceTo(camGoal) < 0.08) camGoal = null;
    }

    controls.update();
    renderer.render(scene, camera);
  }

  // 渲染左侧蓝色零件清单 (BOM)
  function renderBOM() {
    const list = document.getElementById("bomList");
    const activeIds = new Set(DATA.microSteps[activeMicro].placeIds || []);
    const placedBeforeIds = new Set();
    for (let i = 0; i < activeMicro; i++) {
      (DATA.microSteps[i].placeIds || []).forEach(id => placedBeforeIds.add(id));
    }

    // 统计每种 BOM 零件的当前状态
    let totalPieces = 0;
    DATA.bom.forEach(b => { totalPieces += b.qty; });
    document.getElementById("bomSummary").textContent = `${DATA.bom.length}种 / ${totalPieces}颗`;

    list.innerHTML = DATA.bom.map((b, idx) => {
      const pal = PALETTE[b.color] || PALETTE.darkGrey;
      const sName = SHAPE_NAMES[b.type || "plate"] || "零件";
      const matching = DATA.placements.filter(p =>
        (p.bomKey && p.bomKey === b.key) ||
        (!p.bomKey && p.color === b.color && (p.type || "plate") === (b.type || "plate") && p.w === b.w && p.d === b.d)
      );
      const isAct = matching.some(p => activeIds.has(p.id));
      const allDone = matching.length > 0 && matching.every(p => placedBeforeIds.has(p.id));
      const sample = matching[0] || b;
      const thumbUrl = thumbCache.get(getSpecKey(sample)) || thumbCache.get(getSpecKey(b));
      const iconHtml = thumbUrl
        ? `<div class="bom-thumb"><img src="${thumbUrl}" alt="${b.name || sName}" /></div>`
        : `<div class="bom-swatch" style="background:${pal.css}"></div>`;

      return `
        <div class="bom-item ${isAct ? "active-part" : ""} ${allDone ? "placed-part" : ""}" data-bidx="${idx}">
          ${iconHtml}
          <div class="bom-info">
            <div class="bom-name">${b.name || `${pal.name} ${b.w}×${b.d} ${sName}`}</div>
            <div class="bom-spec">${b.w}×${b.d} · ${sName}</div>
          </div>
          <div class="bom-qty">${allDone ? "✓ " : ""}×${b.qty}</div>
        </div>
      `;
    }).join("");

    // 点击某种零件直接跳到第一次使用该零件的微步骤
    list.querySelectorAll(".bom-item").forEach(el => {
      el.onclick = () => {
        const b = DATA.bom[Number(el.dataset.bidx)];
        const foundIdx = DATA.microSteps.findIndex(ms =>
          (ms.placeIds || []).some(pid => {
            const p = DATA.placements.find(x => x.id === pid);
            if (!p) return false;
            return (p.bomKey && p.bomKey === b.key) ||
              (p.color === b.color && (p.type || "plate") === (b.type || "plate") && p.w === b.w && p.d === b.d);
          })
        );
        if (foundIdx >= 0) { activeMicro = foundIdx; syncState(true); }
      };
    });
  }

  // 渲染右侧微步骤指导与底部进度
  function renderGuide() {
    const ms = DATA.microSteps[activeMicro];
    const totalM = DATA.microSteps.length;

    // 统计本微步需要拿的积木规格与数量
    const counts = new Map();
    (ms.placeIds || []).forEach(pid => {
      const p = DATA.placements.find(x => x.id === pid);
      if (!p) return;
      const pal = PALETTE[p.color] || PALETTE.darkGrey;
      const sName = SHAPE_NAMES[p.type || "plate"] || "零件";
      const sk = getSpecKey(p);
      const k = `${sk}||${pal.css}||${pal.name} ${p.w}×${p.d} ${sName}`;
      counts.set(k, (counts.get(k) || 0) + 1);
    });

    const picksHtml = [...counts.entries()].map(([k, cnt]) => {
      const [sk, css, label] = k.split("||");
      const tUrl = thumbCache.get(sk);
      const imgTag = tUrl
        ? `<img class="pick-thumb" src="${tUrl}" alt="${label}" />`
        : `<span class="bom-swatch" style="width:14px;height:14px;background:${css}"></span>`;
      return `<span class="pick-pill">${imgTag}<span>${label}</span> <strong>×${cnt}</strong></span>`;
    }).join("");

    document.getElementById("microHero").innerHTML = `
      <div class="micro-badge-row">
        <span>STEP ${String(DATA.step).padStart(2, "0")} // 第 ${activeMicro + 1} / ${totalM} 小步</span>
        <span>本小步放 ${(ms.placeIds || []).length} 颗</span>
      </div>
      <div class="micro-title">${ms.title}</div>
      <div class="micro-instruction">${ms.instruction}</div>
      <div class="pick-box">${picksHtml}</div>
    `;

    const tl = document.getElementById("microTimeline");
    tl.innerHTML = DATA.microSteps.map((item, idx) => `
      <div class="micro-row ${idx === activeMicro ? "current" : (idx < activeMicro ? "done" : "")}" data-midx="${idx}">
        <span class="m-idx">${DATA.step}.${idx + 1}</span>
        <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${item.title}</span>
        <span style="font-family:var(--mono);font-size:11px;color:var(--muted);">${(item.placeIds || []).length}颗</span>
      </div>
    `).join("");

    tl.querySelectorAll(".micro-row").forEach(row => {
      row.onclick = () => { activeMicro = Number(row.dataset.midx); syncState(true); };
    });
    const curRow = tl.querySelector(".micro-row.current");
    if (curRow) curRow.scrollIntoView({ block: "nearest", behavior: "smooth" });

    // 底部进度与按钮切换
    document.getElementById("microProgText").textContent =
      `第 ${DATA.step} 步 · 小步进度 ${activeMicro + 1} / ${totalM}`;
    document.getElementById("microProgFill").style.width = `${((activeMicro + 1) / totalM) * 100}%`;

    const btnPrev = document.getElementById("btnPrevMicro");
    const btnNext = document.getElementById("btnNextMicro");
    btnPrev.disabled = (activeMicro === 0 && DATA.step === 1);

    if (activeMicro < totalM - 1) {
      btnNext.className = "big-btn primary";
      btnNext.textContent = `下一小步 (${activeMicro + 2}/${totalM}) →`;
    } else if (DATA.step < 45) {
      btnNext.className = "big-btn next-file";
      btnNext.textContent = `✓ 完成第 ${DATA.step} 步 · 进入第 ${DATA.step + 1} 步 ⏭`;
    } else {
      btnNext.className = "big-btn next-file";
      btnNext.textContent = `🏆 全部 45 步拼装完成！返回总目录`;
    }
  }

  function markStepDoneInStorage(stepNum) {
    try {
      const KEY = "ueg_cn171_45files_done";
      const set = new Set(JSON.parse(localStorage.getItem(KEY) || "[]"));
      set.add(stepNum);
      localStorage.setItem(KEY, JSON.stringify([...set]));
    } catch (_) {}
  }

  function bindUI() {
    document.getElementById("stepTagBox").textContent = `STEP ${String(DATA.step).padStart(2, "0")} / 45`;
    document.getElementById("stepTitleH1").textContent = DATA.title;
    document.getElementById("stepPhaseP").textContent = `${DATA.phaseName} · ${DATA.summary}`;
    document.getElementById("refStepImg").src = `./steps/step_${String(DATA.step).padStart(2, "0")}.jpg`;

    const bomPanel = document.getElementById("bomPanel");
    const workspace = document.querySelector(".workspace");
    const backdrop = document.createElement("div");
    backdrop.className = "bom-backdrop";
    if (workspace) workspace.appendChild(backdrop);

    const isOverlayMode = () =>
      window.innerWidth <= 1366 || window.matchMedia("(orientation: portrait)").matches;

    const closeDrawer = () => {
      bomPanel.classList.remove("drawer-open");
      backdrop.classList.remove("show");
      document.getElementById("btnToggleBom").classList.remove("active");
    };

    backdrop.onclick = closeDrawer;

    document.getElementById("btnToggleBom").onclick = (e) => {
      if (isOverlayMode()) {
        const willOpen = !bomPanel.classList.contains("drawer-open");
        bomPanel.classList.toggle("drawer-open", willOpen);
        backdrop.classList.toggle("show", willOpen);
        e.currentTarget.classList.toggle("active", willOpen);
      } else {
        bomPanel.classList.toggle("collapsed");
        setTimeout(() => { resize3D(); draw2DRadar(); }, 260);
      }
    };

    window.addEventListener("resize", () => {
      if (isOverlayMode()) {
        bomPanel.classList.remove("collapsed");
      } else {
        closeDrawer();
      }
    });

    document.getElementById("btnBaseToggle").onclick = (e) => {
      if (!DATA.basePlacements || DATA.basePlacements.length === 0) return;
      baseMode = baseMode === "dim" ? "normal" : (baseMode === "normal" ? "hide" : "dim");
      const labels = { dim: "底座: 半透明", normal: "底座: 实体", hide: "底座: 隐藏" };
      e.currentTarget.textContent = `🧱 ${labels[baseMode]}`;
      syncState(false);
    };
    if (!DATA.basePlacements || DATA.basePlacements.length === 0) {
      document.getElementById("btnBaseToggle").style.display = "none";
    }

    document.getElementById("btnGhostMicro").onclick = (e) => {
      ghostPrevMicro = !ghostPrevMicro;
      e.currentTarget.classList.toggle("active", ghostPrevMicro);
      syncState(false);
    };

    // 动态注入「📊 垂直分层展开 + 红色落点引导线」控制条到 3D 视口顶部
    const hudTop = document.querySelector(".hud-overlay-top");
    if (hudTop) {
      const ctrl = document.createElement("div");
      ctrl.className = "layer-ctrl-box";
      ctrl.innerHTML = `
        <button class="layer-toggle-btn" id="btnSplitToggle">🔴 分层对位</button>
        <input type="range" id="layerSplitSlider" min="0" max="100" value="0" title="拖动垂直拉开各层，显示红色精准落点引导线" />
        <span id="layerSplitVal" style="font-family:var(--mono);min-width:34px;">0%</span>
      `;
      hudTop.appendChild(ctrl);

      const slider = ctrl.querySelector("#layerSplitSlider");
      const valEl = ctrl.querySelector("#layerSplitVal");
      const toggleBtn = ctrl.querySelector("#btnSplitToggle");

      const applySplit = (pct) => {
        layerSplit = pct / 100;
        slider.value = pct;
        valEl.textContent = pct + "%";
        toggleBtn.classList.toggle("active", pct > 0);
        toggleBtn.textContent = pct > 0 ? "🔴 已分层 (合体)" : "🔴 分层对位";
        rebuildRedGuideLines();
      };

      slider.oninput = (e) => applySplit(Number(e.target.value));
      toggleBtn.onclick = () => applySplit(layerSplit > 0.1 ? 0 : 85);
    }

    document.getElementById("btnReplay").onclick = () => { animStart = performance.now(); };

    document.getElementById("btnRefImg").onclick = (e) => {
      const dr = document.getElementById("refDrawer");
      dr.classList.toggle("open");
      e.currentTarget.classList.toggle("active", dr.classList.contains("open"));
    };
    document.getElementById("btnCloseRef").onclick = () => {
      document.getElementById("refDrawer").classList.remove("open");
      document.getElementById("btnRefImg").classList.remove("active");
    };
    document.getElementById("btnEnhanceRef").onclick = () => {
      document.getElementById("refStepImg").classList.toggle("enhanced");
    };

    document.getElementById("btnPrevMicro").onclick = () => {
      if (activeMicro > 0) {
        activeMicro--; syncState(true);
      } else if (DATA.step > 1) {
        window.location.href = `./step_${String(DATA.step - 1).padStart(2, "0")}.html`;
      }
    };

    document.getElementById("btnNextMicro").onclick = () => {
      if (activeMicro < DATA.microSteps.length - 1) {
        activeMicro++; syncState(true);
      } else {
        markStepDoneInStorage(DATA.step);
        if (DATA.step < 45) {
          window.location.href = `./step_${String(DATA.step + 1).padStart(2, "0")}.html`;
        } else {
          window.location.href = `./index.html`;
        }
      }
    };

    window.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft") document.getElementById("btnPrevMicro").click();
      if (e.key === "ArrowRight") document.getElementById("btnNextMicro").click();
    });
  }

  function syncViewportHeight() {
    const vh = (window.visualViewport ? window.visualViewport.height : window.innerHeight);
    document.documentElement.style.setProperty("--app-h", vh + "px");
  }

  window.addEventListener("DOMContentLoaded", () => {
    syncViewportHeight();
    window.addEventListener("resize", syncViewportHeight);
    window.addEventListener("orientationchange", () => setTimeout(() => { syncViewportHeight(); resize3D(); draw2DRadar(); }, 250));
    if (window.visualViewport) window.visualViewport.addEventListener("resize", syncViewportHeight);
    bindUI();
    generatePartThumbnails();
    init3D();
    syncState(true);
  });
})();
