import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRButton } from 'three/addons/webxr/VRButton.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import RAPIER from 'rapier';
import { CONFIG } from './config.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const $ = (s) => document.querySelector(s);
const canvas = $('#view');
const loading = $('#loading');
const loadText = $('#loadText');
const progressBar = $('#progressBar');
const hud = $('#hud');
const statusEl = $('#status');
const warningsEl = $('#warnings');
const hint = $('#hint');

const renderer = new THREE.WebGLRenderer({
  canvas, antialias: true, powerPreference: 'high-performance'
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = false;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.xr.enabled = true;
try { renderer.xr.setReferenceSpaceType('local-floor'); } catch (e) {
  console.warn('local-floor is unavailable; XR runtime will choose the reference space.', e);
}
document.body.appendChild(VRButton.createButton(renderer, {
  optionalFeatures: ['local-floor', 'bounded-floor']
}));

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
pmrem.compileEquirectangularShader();
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.4;  // подбирается на глаз, 0.2–0.8

scene.background = new THREE.Color(0x9aaab9);
const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.04, 250);
camera.rotation.order = 'YXZ';
camera.position.set(0, CONFIG.eyeHeight, 0);

const playerRig = new THREE.Group();
playerRig.name = 'PLAYER_RIG';
playerRig.add(camera);
scene.add(playerRig);

const clock = new THREE.Clock();
const tmpBox = new THREE.Box3();
const tmpSize = new THREE.Vector3();
const tmpCenter = new THREE.Vector3();
const tmpDir = new THREE.Vector3();
const tmpForward = new THREE.Vector3();
const tmpRight = new THREE.Vector3();

let modelRoot = null;
let rapierWorld = null;
let playerBody = null;
let playerCollider = null;
let characterController = null;
let physicsReady = false;
let grounded = false;
let verticalVelocity = 0;
let desktopYaw = 0;
let desktopPitch = 0;
let pointerLocked = false;
let lastSnapTurn = 0;
let bloomComposer = null;
let finalComposer = null;
let gtaoPass = null;
let bloomPass = null;
let mixPass = null;
let postEnabled = true;
let aoEnabled = true;
let bloomEnabled = true;
let gltfLightCount = 0;
let collisionTriangleCount = 0;
let glowSprites = [];
let frameStatusTimer = 0;
const keys = new Set();

const BLOOM_LAYER = 1;
const bloomLayer = new THREE.Layers();
bloomLayer.set(BLOOM_LAYER);
const darkMaterial = new THREE.MeshBasicMaterial({ color: 0x000000 });
const savedMaterials = new Map();

const fill = CONFIG.fillLight;
scene.add(new THREE.HemisphereLight(0xe4f1ff, 0x343b47, fill.hemisphere));
scene.add(new THREE.AmbientLight(0xffffff, fill.ambient));
const dirFill = new THREE.DirectionalLight(0xfff2df, fill.directional);
if (fill.directional > 0) {

dirFill.position.set(-4, 7, 5);
dirFill.castShadow = false;
dirFill.shadow.mapSize.set(1024, 1024);
dirFill.shadow.camera.left = -10;
dirFill.shadow.camera.right = 10;
dirFill.shadow.camera.top = 10;
dirFill.shadow.camera.bottom = -10;
dirFill.shadow.camera.near = 0.1;
dirFill.shadow.camera.far = 30;
dirFill.shadow.bias = -0.0005;

scene.add(dirFill);
}
function logWarn(text) {
  warningsEl.textContent = text;
  console.warn(text);
}
function setLoading(message, progress = null) {
  loadText.textContent = message;
  if (progress !== null) progressBar.style.width = `${Math.max(0, Math.min(100, progress))}%`;
}
function hasKeyword(value, words) {
  const lower = String(value || '').toLowerCase();
  return words.some(word => lower.includes(word));
}

function materialArray(material) {
  return Array.isArray(material) ? material : [material];
}
function isBakedMaterial(mat, object) {
  // 1. Ищем ключевые слова в имени материала, объекта и всех родителей
  const names = [mat?.name || '', object?.name || ''];
  let current = object?.parent;
  while (current) {
    names.push(current.name || '');
    current = current.parent;
  }
  if (hasKeyword(names.join(' '), CONFIG.bakedMaterialKeywords)) return true;

  // 2. GLTF extras: если в Blender на материале/объекте стояло custom property "baked"
  if (mat?.userData?.baked || object?.userData?.baked) return true;

  // 3. Материал уже unlit (KHR_materials_unlit из GLTF) — считаем запечённым
  if (mat?.isMeshBasicMaterial) return true;

  return false;
}

function makeUnlit(mat) {
  // Бейк может лежать в map (Base Color) или в emissiveMap (Emission)
  const bakedMap = mat.map || mat.emissiveMap || null;

  const basic = new THREE.MeshBasicMaterial({
    name: `${mat.name || 'Material'}__CYCLES_BAKE_UNLIT`,
    color: mat.color ? mat.color.clone() : new THREE.Color(0xffffff),
    map: bakedMap,
    alphaMap: mat.alphaMap || null,
    side: mat.side ?? THREE.FrontSide,
    transparent: mat.transparent ?? false,
    opacity: mat.opacity ?? 1,
    alphaTest: mat.alphaTest ?? 0,
    depthWrite: mat.depthWrite ?? true,
    vertexColors: mat.vertexColors ?? false
  });
  // Бейк уже содержит view transform Blender — не тонмаппим повторно
  basic.toneMapped = false;
  if (basic.map) basic.map.colorSpace = THREE.SRGBColorSpace;
  return basic;
}
function isExplicitGlowObject(mesh) {
  const prefix = CONFIG.glow.objectPrefix.toLowerCase();
  let current = mesh;

  // Ищем VR_GLOW_ как на самом меше, так и на родительских Empty-группах.
  while (current && current !== modelRoot) {
    if ((current.name || '').toLowerCase().startsWith(prefix)) return true;
    current = current.parent;
  }

  return false;
}

function setupModelMaterials(root) {
  let unlitCount = 0;
  let litCount = 0;
  let glowCount = 0;
  let autoGlowCount = 0;

  root.traverse(obj => {
    if (!obj.isMesh || !obj.material) return;

    const isGlow = isExplicitGlowObject(obj);

    const source = materialArray(obj.material);
    const converted = source.map(mat => {
      if (isBakedMaterial(mat, obj)) {
        unlitCount++;
        return makeUnlit(mat);
      }

      const copy = mat.clone();

      if (copy.emissive) {
        const hasEmissiveValue =
          copy.emissive.r > 0.001 || copy.emissive.g > 0.001 || copy.emissive.b > 0.001;
        const hasEmissiveMap = !!copy.emissiveMap;
        const intentionalEmissive = hasEmissiveMap || hasEmissiveValue;

        if (isGlow) {
          if (!hasEmissiveValue && hasEmissiveMap) {
            copy.emissive.setRGB(1, 1, 1);
          }
          copy.emissiveIntensity = THREE.MathUtils.clamp(
            Math.max(copy.emissiveIntensity || 0, CONFIG.glow.emissiveMin),
            CONFIG.glow.emissiveMin,
            CONFIG.glow.emissiveMax
          );
        } else if (!intentionalEmissive) {
          // Явно мусорная эмиссия — чистим
          copy.emissive.setRGB(0, 0, 0);
          copy.emissiveIntensity = 0;
          copy.emissiveMap = null;
        }
        // else: intentionalEmissive — оставляем как есть, чтобы мозг/панели светились
      }

      litCount++;
      return copy;
    });

    obj.material = Array.isArray(obj.material) ? converted : converted[0];
// Тени только у PBR: baked-меши (MeshBasicMaterial) всё равно их не принимают
const isBakedMesh = converted.every(m => m.isMeshBasicMaterial);
if (!isBakedMesh) {
  obj.castShadow = true;
  obj.receiveShadow = true;
}
    // Авто-попадание в bloom: любой меш с emissiveMap или заметным emissive
    // получает BLOOM_LAYER. VR-ореол (vrGlow) по-прежнему только у VR_GLOW_.
    const anyEmissive = converted.some(mat => {
      if (!mat || !mat.emissive) return false;
      const v = Math.max(mat.emissive.r, mat.emissive.g, mat.emissive.b);
      const hasMap = !!mat.emissiveMap;
      const hasIntensity = (mat.emissiveIntensity || 0) > 0.3;
      return hasMap || (v > 0.3 && hasIntensity);
    });

    if (isGlow) {
      obj.userData.vrGlow = true;
      obj.layers.enable(BLOOM_LAYER);
      glowCount++;
    } else if (anyEmissive) {
      obj.layers.enable(BLOOM_LAYER);
      autoGlowCount++;
    }
  });

  console.info(
    `[Materials] baked/unlit=${unlitCount}, realtime/lit=${litCount}, ` +
    `glow=${glowCount}, auto-bloom=${autoGlowCount}`
  );

  if (unlitCount === 0) {
    logWarn('Запечённые материалы не найдены. Проверь ключи "baked"/"vr_baked"/"lightmap"/"запеч" на Mesh, материале или родителе.');
  }
  if (glowCount === 0) {
    logWarn('Не найдено объектов VR_GLOW_. VR-ореолы в шлеме не появятся, но bloom на эмиссивах работает через auto-detect.');
  }
}

function setupImportedLights(root) {
  gltfLightCount = 0;
  root.traverse(obj => {
    if (!obj.isLight) return;
    gltfLightCount++;
    obj.visible = true;
    obj.castShadow = false;
  });
  console.info(`[Lights] glTF lights: ${gltfLightCount}`);
  if (gltfLightCount === 0 && CONFIG.extraLights.length === 0) {
    console.warn('В GLB нет экспортированных glTF lights. Добавь их в CONFIG.extraLights.');
  }
}
function setupManualLights() {
  RectAreaLightUniformsLib.init();
  for (const spec of CONFIG.extraLights) {
    const color = new THREE.Color(spec.color || '#ffffff');
    let light = null;

    if (spec.type === 'point') {
      light = new THREE.PointLight(color, spec.intensity ?? 15, spec.distance ?? 8);
    } else if (spec.type === 'spot') {
      light = new THREE.SpotLight(
        color, spec.intensity ?? 28, spec.distance ?? 10,
        spec.angle ?? Math.PI / 5, spec.penumbra ?? 0.35, 2
      );
      if (spec.target) {
        light.target.position.set(...spec.target);
        scene.add(light.target);
      }
    } else if (spec.type === 'area') {
      light = new THREE.RectAreaLight(color, spec.intensity ?? 7, spec.width ?? 2, spec.height ?? 1);
      if (spec.target) light.lookAt(...spec.target);
    }
    if (!light) continue;
    if (spec.position) light.position.set(...spec.position);
    scene.add(light);
  }
}

function createGlowMap() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(128, 128, 3, 128, 128, 126);
  g.addColorStop(0, 'rgba(255,255,255,0.82)');
  g.addColorStop(0.16, 'rgba(190,225,255,0.48)');
  g.addColorStop(0.42, 'rgba(100,175,255,0.17)');
  g.addColorStop(1, 'rgba(70,130,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
function createVRGlow(root) {
  const map = createGlowMap();
  root.updateMatrixWorld(true);
  let count = 0;

  root.traverse(obj => {
    if (!obj.isMesh || !obj.userData.vrGlow || count >= CONFIG.glow.maxHalos) return;

    tmpBox.setFromObject(obj);
    tmpBox.getSize(tmpSize);
    tmpBox.getCenter(tmpCenter);

    const largest = Math.max(tmpSize.x, tmpSize.y, tmpSize.z);
    if (!Number.isFinite(largest) || largest < 0.15) return;

    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map,
      color: 0xa9dcff,
      opacity: CONFIG.glow.vrHaloOpacity,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      toneMapped: false
    }));

    sprite.position.copy(tmpCenter);
    const size = Math.max(0.55, largest * 1.25);
    sprite.scale.set(size, size, 1);
    sprite.renderOrder = 8;
    sprite.visible = renderer.xr.isPresenting;

    scene.add(sprite);
    glowSprites.push(sprite);
    count++;
  });

  console.info(`[VR glow] halos: ${count}`);
}

function setVRGlowVisibility(visible) {
  glowSprites.forEach(sprite => {
    sprite.visible = visible;
  });
}

// -----------------------------------------------------------------------------
// POST PROCESSING — selected Bloom + subtle GTAO on monitor; bypassed in WebXR
// -----------------------------------------------------------------------------
function isTransparentObject(obj) {
  return materialArray(obj.material).some(mat => {
    if (!mat) return false;

    const transmission = Number(mat.transmission ?? 0);
    const opacity = typeof mat.opacity === 'number' ? mat.opacity : 1;

    return mat.transparent === true || opacity < 0.995 || transmission > 0.001;
  });
}

function darkenNonBloomed(obj) {
  if (!obj.isMesh || !obj.visible || bloomLayer.test(obj.layers)) return;

  savedMaterials.set(obj.uuid, {
    material: obj.material,
    visible: obj.visible
  });

  // Стекло и transmission-поверхности убираем из bloom-render,
  // чтобы они не создавали собственный ореол.
  // Обычные чёрные меши остаются в depth buffer и продолжают закрывать объекты за ними.
  if (isTransparentObject(obj)) {
    obj.visible = false;
  } else {
    obj.material = darkMaterial;
  }
}

function restoreMaterial(obj) {
  const saved = savedMaterials.get(obj.uuid);
  if (!saved) return;

  obj.material = saved.material;
  obj.visible = saved.visible;
  savedMaterials.delete(obj.uuid);
}

function excludeTransparentFromGTAO(pass) {
  const originalRender = pass.render.bind(pass);

  pass.render = function(rendererArg, writeBuffer, readBuffer, deltaTime, maskActive) {
    const hidden = [];

    scene.traverse(obj => {
      if (!obj.isMesh || !obj.visible || !isTransparentObject(obj)) return;
      hidden.push([obj, obj.visible]);
      obj.visible = false;
    });

    try {
      return originalRender(
        rendererArg,
        writeBuffer,
        readBuffer,
        deltaTime,
        maskActive
      );
    } finally {
      for (const [obj, wasVisible] of hidden) {
        obj.visible = wasVisible;
      }
    }
  };
}

let postFXReady = false;

function disposePostFX() {
  if (bloomComposer) {
    bloomComposer.renderTarget1?.dispose();
    bloomComposer.renderTarget2?.dispose();
    bloomComposer = null;
  }
  if (finalComposer) {
    finalComposer.renderTarget1?.dispose();
    finalComposer.renderTarget2?.dispose();
    finalComposer = null;
  }
  gtaoPass = null;
  bloomPass = null;
  mixPass = null;
  postFXReady = false;
}

function setupPostFX() {
  disposePostFX();
  if (!postEnabled) return;

  try {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const pixelRatio = renderer.getPixelRatio();

    // --- Bloom composer (только если bloomEnabled) ---
    if (bloomEnabled) {
      const bloomTarget = new THREE.WebGLRenderTarget(
        Math.floor(width * pixelRatio),
        Math.floor(height * pixelRatio),
        { type: THREE.HalfFloatType }
      );
      bloomComposer = new EffectComposer(renderer, bloomTarget);
      bloomComposer.renderToScreen = false;
      bloomComposer.addPass(new RenderPass(scene, camera));

      bloomPass = new UnrealBloomPass(
        new THREE.Vector2(width * pixelRatio, height * pixelRatio),
        1.0,
        CONFIG.postFX.bloomRadius,
        CONFIG.postFX.bloomThreshold
      );
      bloomPass.strength = 1.0;
      bloomComposer.addPass(bloomPass);
    }

    // --- Final composer ---
    const finalTarget = new THREE.WebGLRenderTarget(
      Math.floor(width * pixelRatio),
      Math.floor(height * pixelRatio),
      { type: THREE.HalfFloatType }
    );
    finalComposer = new EffectComposer(renderer, finalTarget);
    finalComposer.addPass(new RenderPass(scene, camera));

    // --- GTAO (только если aoEnabled) ---
    if (aoEnabled) {
      const aoScale = THREE.MathUtils.clamp(CONFIG.postFX.aoScale, 0.4, 1.0);
      gtaoPass = new GTAOPass(
        scene,
        camera,
        Math.max(1, Math.floor(width * pixelRatio * aoScale)),
        Math.max(1, Math.floor(height * pixelRatio * aoScale))
      );
      gtaoPass.output = GTAOPass.OUTPUT.Default;
      gtaoPass.blendIntensity = CONFIG.postFX.aoBlend;
      gtaoPass.updateGtaoMaterial({
        radius: CONFIG.postFX.aoRadius,
        thickness: CONFIG.postFX.aoThickness,
        distanceFallOff: 1.0,
        scale: 1.0,
        samples: 8
      });
      gtaoPass.updatePdMaterial({ radius: 4, rings: 2, samples: 8 });
      excludeTransparentFromGTAO(gtaoPass);
      finalComposer.addPass(gtaoPass);
    }

    // --- Bloom mix (только если bloomEnabled) ---
    if (bloomEnabled) {
      const mixMaterial = new THREE.ShaderMaterial({
        uniforms: {
          baseTexture: { value: null },
          bloomTexture: { value: null },
          bloomStrength: { value: CONFIG.postFX.bloomStrength }
        },
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform sampler2D baseTexture;
          uniform sampler2D bloomTexture;
          uniform float bloomStrength;
          varying vec2 vUv;
          void main() {
            vec4 base = texture2D(baseTexture, vUv);
            vec3 bloom = texture2D(bloomTexture, vUv).rgb;
            gl_FragColor = vec4(base.rgb + bloom * bloomStrength, base.a);
          }
        `
      });
      mixPass = new ShaderPass(mixMaterial, 'baseTexture');
      finalComposer.addPass(mixPass);
    }

    finalComposer.addPass(new OutputPass());
    resizePostFX();
    postFXReady = true;

  } catch (error) {
    console.error('[PostFX]', error);
    logWarn(`Постобработка не запустилась: ${error.message}`);
    postFXReady = false;
  }
}
function updatePostFX() {
  if (gtaoPass) gtaoPass.enabled = aoEnabled;
  if (mixPass) mixPass.enabled = bloomEnabled;
}
function resizePostFX() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const pixelRatio = renderer.getPixelRatio();

  if (bloomComposer) bloomComposer.setSize(width, height);
  if (finalComposer) finalComposer.setSize(width, height);

  if (gtaoPass) {
    const scale = THREE.MathUtils.clamp(CONFIG.postFX.aoScale, 0.4, 1.0);
    gtaoPass.setSize(
      Math.max(1, Math.floor(width * pixelRatio * scale)),
      Math.max(1, Math.floor(height * pixelRatio * scale))
    );
  }
}




function buildCollisionMesh(root) {
  root.updateMatrixWorld(true);
  const vertices = [];
  const indices = [];
  const v = new THREE.Vector3();
  let accepted = 0;
  let skipped = 0;

  root.traverse(obj => {
    if (!obj.isMesh || obj.isSkinnedMesh || obj.isInstancedMesh || obj.userData.noCollider) return;
    if (hasKeyword(obj.name, CONFIG.skipCollisionKeywords)) { skipped++; return; }

    const pos = obj.geometry?.attributes?.position;
    if (!pos || pos.count < 3) return;
    const base = vertices.length / 3;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
      vertices.push(v.x, v.y, v.z);
    }

    const idx = obj.geometry.index?.array;
    if (idx) {
      for (let i = 0; i + 2 < idx.length; i += 3) {
        indices.push(base + idx[i], base + idx[i + 1], base + idx[i + 2]);
      }
    } else {
      for (let i = 0; i + 2 < pos.count; i += 3) {
        indices.push(base + i, base + i + 1, base + i + 2);
      }
    }
    accepted++;
  });

  if (vertices.length < 9 || indices.length < 3) throw new Error('В GLB не найдены Mesh-треугольники для коллизий.');
  collisionTriangleCount = indices.length / 3;
  console.info(`[Physics] ${accepted} meshes / ${collisionTriangleCount} triangles / ${skipped} skipped`);
  if (collisionTriangleCount > CONFIG.collisionTriangleWarning) {
    logWarn(`Коллайдер содержит ${collisionTriangleCount.toLocaleString('ru-RU')} треугольников — первая загрузка может быть долгой.`);
  }

  const verts = new Float32Array(vertices);
  const tris = new Uint32Array(indices);
  const colliderDesc = RAPIER.ColliderDesc.trimesh(verts, tris)
    .setFriction(0.8)
    .setRestitution(0);
  rapierWorld.createCollider(colliderDesc);
}

async function initPhysics(root) {
  await RAPIER.init();
  rapierWorld = new RAPIER.World({ x: 0, y: -CONFIG.movement.gravity, z: 0 });
  buildCollisionMesh(root);

  const m = CONFIG.movement;
  const feet = CONFIG.spawnFeet;
  const centerY = feet[1] + m.capsuleHalfHeight + m.capsuleRadius;

  const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased()
    .setTranslation(feet[0], centerY, feet[2]);
  playerBody = rapierWorld.createRigidBody(bodyDesc);

  const colDesc = RAPIER.ColliderDesc.capsule(m.capsuleHalfHeight, m.capsuleRadius)
    .setFriction(0)
    .setRestitution(0);
  playerCollider = rapierWorld.createCollider(colDesc, playerBody);

  characterController = rapierWorld.createCharacterController(m.collisionOffset);
  characterController.setUp({ x: 0, y: 1, z: 0 });
  characterController.setMaxSlopeClimbAngle(48 * Math.PI / 180);
  characterController.enableAutostep(m.maxStepHeight, 0.18, true);
  characterController.enableSnapToGround(m.snapToGround);

  physicsReady = true;
  resetPlayer();
}

function resetPlayer() {
  if (!physicsReady) return;
  const m = CONFIG.movement;
  const feet = CONFIG.spawnFeet;
  const y = feet[1] + m.capsuleHalfHeight + m.capsuleRadius;
  playerBody.setTranslation({ x: feet[0], y, z: feet[2] }, true);
  playerBody.setNextKinematicTranslation({ x: feet[0], y, z: feet[2] });
  playerRig.position.set(feet[0], feet[1], feet[2]);
  desktopYaw = 0;
  desktopPitch = 0;
  playerRig.rotation.set(0, 0, 0);
  camera.rotation.set(0, 0, 0);
  camera.position.set(0, renderer.xr.isPresenting ? 0 : CONFIG.eyeHeight, 0);
  verticalVelocity = 0;
  grounded = false;
}

function desktopMoveVector() {
  let x = 0, z = 0;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) x -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) x += 1;
  if (keys.has('KeyW') || keys.has('ArrowUp')) z -= 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) z += 1;
  const len = Math.hypot(x, z);
  if (len > 1) { x /= len; z /= len; }

  const c = Math.cos(desktopYaw), s = Math.sin(desktopYaw);
  // Rotate local (x,z) by player yaw. W at yaw=0 means world -Z.
  return new THREE.Vector3(c * x + s * z, 0, -s * x + c * z);
}
function readGamepadStick(axes) {
  if (!axes || axes.length < 2) return { x: 0, y: 0 };
  // Most XR controllers expose left/right stick as axes 0/1 or 2/3.
  let x = axes.length >= 4 ? axes[2] : axes[0];
  let y = axes.length >= 4 ? axes[3] : axes[1];
  if (Math.abs(x) < 0.16) x = 0;
  if (Math.abs(y) < 0.16) y = 0;
  return { x, y };
}
function vrMoveVector() {
  let move = { x: 0, y: 0 };
  let turn = { x: 0, y: 0 };
  const session = renderer.xr.getSession();
  if (session) {
    for (const source of session.inputSources) {
      if (!source.gamepad) continue;
      const stick = readGamepadStick(source.gamepad.axes);
      if (source.handedness === 'left') move = stick;
      if (source.handedness === 'right') turn = stick;
    }
  }
  if (Math.abs(turn.x) > 0.72 && performance.now() - lastSnapTurn > 300) {
    playerRig.rotation.y += turn.x > 0 ? -Math.PI / 6 : Math.PI / 6;
    lastSnapTurn = performance.now();
  }

  const xrCamera = renderer.xr.getCamera(camera);
  xrCamera.getWorldDirection(tmpForward);
  tmpForward.y = 0;
  if (tmpForward.lengthSq() < 0.0001) tmpForward.set(0, 0, -1);
  tmpForward.normalize();
  tmpRight.set(-tmpForward.z, 0, tmpForward.x).normalize();

  tmpDir.set(0, 0, 0)
    .addScaledVector(tmpRight, move.x)
    .addScaledVector(tmpForward, -move.y);
  if (tmpDir.lengthSq() > 1) tmpDir.normalize();
  return tmpDir.clone();
}

function updatePlayer(dt) {
  if (!physicsReady) return;
  const inVR = renderer.xr.isPresenting;
  const m = CONFIG.movement;
  const direction = inVR ? vrMoveVector() : desktopMoveVector();
  const speed = !inVR && (keys.has('ShiftLeft') || keys.has('ShiftRight')) ? m.runSpeed : m.walkSpeed;

  if (grounded && verticalVelocity < 0) verticalVelocity = -0.5;
  else verticalVelocity -= m.gravity * dt;

  if (!inVR && keys.has('Space') && grounded) {
    verticalVelocity = m.jumpSpeed;
    grounded = false;
  }

  const desired = {
    x: direction.x * speed * dt,
    y: verticalVelocity * dt,
    z: direction.z * speed * dt
  };
  characterController.computeColliderMovement(playerCollider, desired);
  const corrected = characterController.computedMovement();
  grounded = characterController.computedGrounded();

  const p = playerBody.translation();
  playerBody.setNextKinematicTranslation({
    x: p.x + corrected.x,
    y: p.y + corrected.y,
    z: p.z + corrected.z
  });
  rapierWorld.timestep = Math.max(1 / 120, Math.min(dt, 1 / 30));
  rapierWorld.step();

  const next = playerBody.translation();
  const mY = m.capsuleHalfHeight + m.capsuleRadius;
  playerRig.position.set(next.x, next.y - mY, next.z);
  if (grounded && verticalVelocity < 0) verticalVelocity = -0.5;
}

function updateStatus() {
  if (!physicsReady) return;
  const p = playerBody.translation();
  const mode = renderer.xr.isPresenting ? 'VR' : 'Монитор';
  statusEl.textContent =
    `${mode} · физика активна · GLB-светильников: ${gltfLightCount} · коллайдер: ${collisionTriangleCount.toLocaleString('ru-RU')} треугольников · XYZ ${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}`;
}

// Input handling
renderer.domElement.addEventListener('click', () => {
  if (!renderer.xr.isPresenting && document.pointerLockElement !== renderer.domElement) {
    renderer.domElement.requestPointerLock?.();
  }
});
document.addEventListener('pointerlockchange', () => {
  pointerLocked = document.pointerLockElement === renderer.domElement;
  hint.classList.toggle('hidden', pointerLocked || renderer.xr.isPresenting);
});
document.addEventListener('mousemove', e => {
  if (!pointerLocked || renderer.xr.isPresenting) return;
  desktopYaw -= e.movementX * 0.0021;
  desktopPitch -= e.movementY * 0.0019;
  desktopPitch = THREE.MathUtils.clamp(desktopPitch, -1.52, 1.52);
  playerRig.rotation.y = desktopYaw;
  camera.rotation.x = desktopPitch;
});
document.addEventListener('keydown', e => {
  keys.add(e.code);
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
});
document.addEventListener('keyup', e => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

renderer.xr.addEventListener('sessionstart', () => {
  setVRGlowVisibility(true);
  camera.position.set(0, 0, 0); // local-floor reference space supplies headset height
  hint.classList.add('hidden');
});

renderer.xr.addEventListener('sessionend', () => {
  setVRGlowVisibility(false);
  camera.position.set(0, CONFIG.eyeHeight, 0);
  if (!pointerLocked) hint.classList.remove('hidden');
});

$('#resetBtn').addEventListener('click', resetPlayer);
$('#postToggle').addEventListener('change', e => {
  postEnabled = e.target.checked;
  setupPostFX();
});
$('#aoToggle').addEventListener('change', e => {
  aoEnabled = e.target.checked;
  setupPostFX();
});
$('#bloomToggle').addEventListener('change', e => {
  bloomEnabled = e.target.checked;
  setupPostFX();
});
function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();

  renderer.setSize(window.innerWidth, window.innerHeight);
  resizePostFX();
}

window.addEventListener('resize', onResize);

function renderFrame(dt) {
  if (renderer.xr.isPresenting || !postEnabled || !finalComposer || !postFXReady) {
    renderer.render(scene, camera);
    return;
  }

  if (bloomEnabled && bloomComposer && mixPass) {
    const oldBackground = scene.background;
    scene.background = new THREE.Color(0x000000);
    try {
      scene.traverse(darkenNonBloomed);
      bloomComposer.render(dt);
      mixPass.material.uniforms.bloomTexture.value = bloomComposer.readBuffer.texture;
    } finally {
      scene.traverse(restoreMaterial);
      scene.background = oldBackground;
    }
  }

  finalComposer.render(dt);
}
async function loadScene() {
  try {
    setLoading('Загружаю GLB…', 0);
    const loader = new GLTFLoader();
    const gltf = await new Promise((resolve, reject) => {
      loader.load(CONFIG.modelUrl, resolve, event => {
        if (event.total > 0) {
          const pct = Math.round(event.loaded / event.total * 90);
          setLoading(`Загрузка модели: ${Math.round(event.loaded / event.total * 100)}%`, pct);
        }
      }, reject);
    });

    modelRoot = gltf.scene;
    modelRoot.name = 'SCHOOL_MODEL';
    scene.add(modelRoot);
    modelRoot.updateMatrixWorld(true);

    setupModelMaterials(modelRoot);
    setupImportedLights(modelRoot);
    setupManualLights();
    createVRGlow(modelRoot);

    setLoading('Создаю физический коллайдер…', 92);
    await initPhysics(modelRoot);

    setLoading('Готово', 100);
    loading.classList.add('hidden');
    hud.classList.remove('hidden');
    hint.classList.toggle('hidden', pointerLocked || renderer.xr.isPresenting);

    setupPostFX();
    updateStatus();
  } catch (error) {
    console.error(error);
    setLoading(`Ошибка запуска: ${error.message}. Проверь models/school.glb и локальный сервер.`);
    logWarn('Если ошибка касается импорта Rapier/Three.js, проверь доступ к CDN и интернет-соединение.');
  }
}

let statusTimer = 0;
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 1 / 30);
  updatePlayer(dt);
  renderFrame(dt);
  statusTimer += dt;
  if (statusTimer > 0.25) {
    updateStatus();
    statusTimer = 0;
  }
});

loadScene();
