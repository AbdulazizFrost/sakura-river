# SAKURA — architecture

Plain ES modules, no build step. Three.js r170 is loaded through an import map.
Everything visual and audible is generated in code at start-up.

```
index.html            import map, DOM shell
css/style.css         minimal translucent UI, title screen, 9:16 stage
js/main.js            App: renderer, scene graph, frame loop, origin rebasing, settings application
js/config.js          quality presets, time-of-day palettes, default settings (+ localStorage)
js/utils/math.js      seeded RNG, simplex noise, fbm, easing / damping helpers
js/utils/geometry.js  GeoBuilder (merging primitives into one BufferGeometry), tubes, limbs
js/utils/textures.js  canvas / data textures: foliage atlas, bark, wood, straw, roof tiles,
                      fabric, plaster, shoji paper, water normal map, tiling noise
js/world/riverPath.js analytic infinite river centre line + width (path space)
js/world/terrain.js   height & colour field of the valley; per-chunk terrain and water strips
js/world/atmosphere.js shared uniforms, material patcher (wind + height fog + sun haze),
                      sky dome with procedural clouds, aerial-perspective mountain rings, lights
js/world/water.js     river shader: waves, normal maps, planar reflection, fresnel, glints,
                      shore foam, depth tint, boat wake, pole ripples, drifting carpet of fallen petals
js/world/flora.js     procedural trees (4 sakura kinds incl. the leaning riverside cherry that forms the
                      blossom tunnel, pine, green tree; 2 LODs), grass/reeds, rocks
js/world/structures.js houses, storehouse, torii, stone and paper post lanterns (instanced per chunk),
                      arched bridge, jetty
js/world/chunks.js    ChunkManager: pooled 64 m chunks, time-sliced generation, LOD, recycling
js/world/boat.js      wooden boat + procedurally modelled boatman, pole-stroke animation with IK
js/world/boatmanModel.js  loads the converted boatman (assets/boatman) as a SkinnedMesh
js/world/boatmanRig.js    stroke cycle: pole line constraints (body, hat, gunwale, reach), arm IK
                          with collision-aware elbow swivel, grip fitted to the hand mesh, trunk aim
tools/convert_boatman.py  FBX -> assets/boatman: auto skeleton, skin weights, collision profile
tools/reel/            Reels video "game on top, its code below": capture_server.py (serves the game and
                      receives frames), capture.js (frame-exact capture + offline soundscape render),
                      compose.py (code-editor panel, layout, loudness, H.264 encode)
js/fx/petals.js       falling petals that land and float downstream (instanced)
js/fx/birds.js        distant flocks (instanced, flapping in the vertex shader)
js/fx/mist.js         drifting layered river mist
js/camera/cameraRig.js follow / free orbit / cinematic director (7 shot types), mouse + touch
js/audio/soundscape.js Web Audio synthesis: stream, lapping waves, wind, leaves, birdsong, splashes
js/ui/ui.js           title screen, HUD, settings panel, keyboard shortcuts, toasts, recording mode
```

Coordinate spaces
* **Path space** – the river runs along −Z forever; `s = −z` is the distance travelled.
* **Render space** – path space shifted by `worldRoot.position.z`. When the boat has travelled
  1024 m the root is re-based by a multiple of 512 m, so float precision never degrades and
  every tiling texture / wave in the shaders (periods dividing 512 m) stays seamless.

Frame
1. Boat advances along the path, boatman animates, splash events go to audio + water ripples.
2. Re-base if needed, chunk manager recycles / builds chunks within a per-frame time budget.
3. Camera rig, petals, birds, mist, sky, sun-shadow box follow.
4. Optional planar reflection pass (lower resolution, water/mist/grass/petals excluded), then the main pass.
