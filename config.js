// Настройки проекта. Координаты extraLights и spawnFeet — Three.js (Y вверх).
export const CONFIG = {
  modelUrl: './models/school.glb',

  // Локальная точка ног из Blender, пересчитанная для стандартного glTF +Y Up:
  // Blender (X, Y, Z) -> Three.js (X, Z, -Y)
  spawnFeet: [0.274378, -1.17016, 1.14875],
  eyeHeight: 1.65,

  movement: {
    walkSpeed: 2.25,
    runSpeed: 3.5,
    gravity: 9.81,
    jumpSpeed: 4.3,
    capsuleRadius: 0.27,
    capsuleHalfHeight: 0.53,
    collisionOffset: 0.015,
    maxStepHeight: 0.22,
    snapToGround: 0.22
  },

  // Материалы с любым из этих фрагментов имени станут unlit:
  // запечённая Cycles-картинка не будет повторно затемняться браузерным светом.
  bakedMaterialKeywords: ['vr_baked', 'baked', 'bake_combined', 'lightmap', 'запеч'],

  // Свечение только для явно отмеченных объектов / групп в Blender.
  // Название самого Mesh или одного из его родителей должно начинаться с VR_GLOW_.
  // Не используй этот префикс для обычного стекла и белых декоративных поверхностей.
  glow: {
    objectPrefix: 'VR_GLOW_',
    emissiveMin: 0.75,
    emissiveMax: 1.15,
    vrHaloOpacity: 0.055,
    maxHalos: 8
  },

  // Декоративные помощники/светящиеся маркеры не должны становиться препятствиями.
  skipCollisionKeywords: ['glow_helper', 'light_helper', 'lamp_gizmo', 'световой_ореол'],

  // Добавь сюда светильники Blender Area Light, если они не экспортировались в GLB.
  // intensity подбирается под масштаб/материалы сцены; значения — стартовые.
  // Все координаты и target в Three.js.
extraLights: [
  { type: 'point', position: [4.95996, 0.757549, 4.83457], color: '#fff4e0', intensity: 6, distance: 12, decay: 1 },
  { type: 'point', position: [4.95996, 0.757549, 0.589463], color: '#fff4e0', intensity: 6, distance: 12, decay: 1 },
  { type: 'point', position: [1.3979,  0.757549, 0.589463], color: '#fff4e0', intensity: 6, distance: 12, decay: 1 },
  { type: 'point', position: [1.3979,  0.757549, 4.83457],  color: '#fff4e0', intensity: 6, distance: 12, decay: 1 },
  { type: 'point', position: [0.197615, 0.757549, 0.589463], color: '#fff4e0', intensity: 6, distance: 12, decay: 1 },
  { type: 'point', position: [0.197615, 0.757549, 4.83457],  color: '#fff4e0', intensity: 6, distance: 12, decay: 1 }
],
fillLight: {
  hemisphere: 1.8,
  ambient: 0.2,
  directional: 0.0
},

postFX: {
  bloomStrength: 0.45,
  bloomRadius: 0.55,
  bloomThreshold: 0.72,

  aoScale: 0.65,
  aoBlend: 0.4,
  aoRadius: 0.18,
  aoThickness: 0.3
}
,



  // Треугольный коллайдер строится из всей геометрии GLB. Для очень больших сцен
  // можно исключать мелкую декорацию, добавляя фрагмент её имени сюда.
  collisionTriangleWarning: 450000
};
