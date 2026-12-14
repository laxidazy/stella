(() => {
  const canvas = document.querySelector('#particle-wave');
  if (!canvas) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let enabled = true;
  try {
    enabled = localStorage.getItem('cc-background-motion') !== 'off';
  } catch {}
  const defaults = { density: 100, brightness: 100, speed: 100, response: 100 };
  let options = { ...defaults };
  try {
    const saved = JSON.parse(localStorage.getItem('cc-background-options') || '{}');
    for (const [key, min, max] of [
      ['density', 25, 200],
      ['brightness', 20, 140],
      ['speed', 0, 200],
      ['response', 0, 200],
    ])
      if (Number.isFinite(saved?.[key])) options[key] = Math.min(max, Math.max(min, saved[key]));
  } catch {}
  const gl = canvas.getContext('webgl', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'low-power',
  });
  if (!gl) {
    canvas.hidden = true;
    return;
  }
  const vertex = `
  attribute vec2 a_grid;
  uniform float u_time;
  uniform float u_aspect;
  uniform float u_ratio;
  uniform vec2 u_pointer;
  varying float v_light;
  void main(){
   // Continue the mesh well past the camera, especially along its far edge.
   // The original short plane exposed an empty corner as the crests moved.
   float x=a_grid.x*12.5;
   float z=mix(-7.0,20.0,(a_grid.y+1.0)*.5);
   float t=u_time*.22;
   float wave=sin(x*.68+z*.53-t)*1.25;
   wave+=sin(z*1.12-x*.25+t*.7)*.38;
   float fold=exp(-pow((x+z*.62-sin(t*.47)*1.6)*.42,2.0));
   wave+=fold*sin(z*.65+t*.56)*1.35;
   float angle=-.29+u_pointer.x*.025;
   float rx=x*cos(angle)+z*sin(angle);
   float rz=-x*sin(angle)+z*cos(angle);
   float depth=7.4+rz*.55-wave*.34;
   float py=wave*.85+rz*.65+u_pointer.y*.08;
   // Overscan the wave beyond the viewport, including on wide displays.
   float cover=2.7*max(1.0,u_aspect/1.45);
   gl_Position=vec4((rx-py*.18+u_pointer.x*.12)*cover/u_aspect,(py*1.12+rx*.13)*cover,0.,depth);
   gl_PointSize=clamp(25.0/depth,1.15,7.0)*u_ratio;
   float crest=.5+.5*sin(x*.68+z*.53-t);
   v_light=clamp(.42+crest*.32+fold*.2+(8.0-depth)*.05,.26,.98);
  }`;
  const fragment = `
  precision mediump float;
  varying float v_light;
  uniform float u_brightness;
  void main(){
   float distance=length(gl_PointCoord-vec2(.5));
   float edge=1.0-smoothstep(.18,.5,distance);
   vec3 blue=mix(vec3(.23,.38,.64),vec3(.52,.71,1.),v_light);
   gl_FragColor=vec4(blue,edge*v_light*.9*u_brightness);
  }`;
  let program,
    uniforms,
    count,
    gridBuffer,
    raf = 0,
    last = 0,
    phase = 0,
    lost = false;
  let pointer = { x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0 };
  function shader(type, source) {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error('Particle shader unavailable');
    return s;
  }
  function setup() {
    program = gl.createProgram();
    const vs = shader(gl.VERTEX_SHADER, vertex),
      fs = shader(gl.FRAGMENT_SHADER, fragment);
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw Error('Particle renderer unavailable');
    gl.useProgram(program);
    gridBuffer = gl.createBuffer();
    rebuildGrid();
    const attribute = gl.getAttribLocation(program, 'a_grid');
    gl.enableVertexAttribArray(attribute);
    gl.vertexAttribPointer(attribute, 2, gl.FLOAT, false, 0, 0);
    uniforms = Object.fromEntries(
      ['time', 'aspect', 'ratio', 'pointer', 'brightness'].map((name) => [
        name,
        gl.getUniformLocation(program, 'u_' + name),
      ]),
    );
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.clearColor(0.012, 0.023, 0.044, 1);
  }
  let smallLayout = innerWidth < 700;
  function rebuildGrid() {
    const small = innerWidth < 700,
      factor = Math.sqrt(options.density / 100),
      columns = Math.round((small ? 168 : 280) * factor),
      rows = Math.round((small ? 196 : 300) * factor),
      grid = new Float32Array(columns * rows * 2);
    let i = 0;
    for (let row = 0; row < rows; row++)
      for (let column = 0; column < columns; column++) {
        grid[i++] = (column / (columns - 1)) * 2 - 1;
        grid[i++] = (row / (rows - 1)) * 2 - 1;
      }
    count = columns * rows;
    gl.bindBuffer(gl.ARRAY_BUFFER, gridBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, grid, gl.STATIC_DRAW);
    smallLayout = small;
  }
  function resize() {
    if (lost) return;
    if (smallLayout !== innerWidth < 700) rebuildGrid();
    const ratio = Math.min(devicePixelRatio || 1, innerWidth * innerHeight > 2000000 ? 1 : 1.4);
    canvas.width = Math.round(innerWidth * ratio);
    canvas.height = Math.round(innerHeight * ratio);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform1f(uniforms.ratio, ratio);
    gl.uniform1f(uniforms.aspect, innerWidth / innerHeight);
    draw();
  }
  function draw() {
    if (lost) return;
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(uniforms.time, phase);
    gl.uniform1f(uniforms.brightness, options.brightness / 100);
    gl.uniform2f(uniforms.pointer, pointer.x, pointer.y);
    gl.drawArrays(gl.POINTS, 0, count);
  }
  function frame(stamp) {
    raf = requestAnimationFrame(frame);
    if (last && stamp - last < 32) return;
    const dt = last ? Math.min((stamp - last) / 1000, 0.05) : 0;
    last = stamp;
    phase += (dt * options.speed) / 100;
    // A critically damped spring keeps decorative pointer response continuous.
    pointer.vx += (25 * (pointer.tx - pointer.x) - 10 * pointer.vx) * dt;
    pointer.vy += (25 * (pointer.ty - pointer.y) - 10 * pointer.vy) * dt;
    pointer.x += pointer.vx * dt;
    pointer.y += pointer.vy * dt;
    draw();
  }
  let toggle;
  function schedule() {
    cancelAnimationFrame(raf);
    raf = 0;
    last = 0;
    if (toggle) {
      toggle.checked = enabled && !reduced.matches;
      toggle.disabled = reduced.matches;
      toggle.title = reduced.matches
        ? 'Your system reduced-motion preference keeps the background still.'
        : '';
    }
    if (lost || document.hidden) return;
    if (enabled && !reduced.matches) raf = requestAnimationFrame(frame);
    else draw();
  }
  try {
    setup();
    resize();
  } catch {
    canvas.hidden = true;
    return;
  }
  const settings = document.querySelector('.settings > div');
  if (settings) {
    const group = document.createElement('section');
    group.className = 'experience-group';
    const title = document.createElement('h3');
    title.textContent = 'Background appearance';
    group.append(title);
    const label = document.createElement('label');
    label.className = 'background-motion-setting';
    toggle = document.createElement('input');
    toggle.type = 'checkbox';
    label.append(toggle, document.createTextNode(' Animate particle background'));
    group.append(label);
    toggle.onchange = () => {
      enabled = toggle.checked;
      try {
        localStorage.setItem('cc-background-motion', enabled ? 'on' : 'off');
      } catch {}
      schedule();
    };
    const controls = document.createElement('div');
    controls.className = 'appearance-controls';
    const fields = {};
    const save = () => {
      try {
        localStorage.setItem('cc-background-options', JSON.stringify(options));
      } catch {}
    };
    let rebuildTimer;
    for (const [key, name, min, max] of [
      ['density', 'Dot density', 25, 200],
      ['brightness', 'Brightness', 20, 140],
      ['speed', 'Animation speed', 0, 200],
      ['response', 'Mouse response', 0, 200],
    ]) {
      const field = document.createElement('label'),
        text = document.createElement('span'),
        output = document.createElement('output'),
        input = document.createElement('input');
      text.textContent = name;
      input.id = 'background-' + key;
      input.type = 'range';
      input.min = min;
      input.max = max;
      input.step = 5;
      input.value = options[key];
      output.htmlFor = input.id;
      output.textContent = options[key] + '%';
      field.append(text, output, input);
      controls.append(field);
      fields[key] = { input, output };
      input.oninput = () => {
        options[key] = Number(input.value);
        output.textContent = options[key] + '%';
        save();
        if (key === 'density') {
          clearTimeout(rebuildTimer);
          rebuildTimer = setTimeout(() => {
            if (!lost) {
              rebuildGrid();
              draw();
            }
          }, 80);
        } else {
          if (key === 'response') pointer.tx = pointer.ty = 0;
          draw();
        }
      };
    }
    const presets = document.createElement('div');
    presets.className = 'row';
    for (const [name, values] of [
      ['Calm', { density: 70, brightness: 65, speed: 45, response: 40 }],
      ['Default', defaults],
      ['Immersive', { density: 150, brightness: 110, speed: 70, response: 125 }],
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = name;
      button.onclick = () => {
        options = { ...values };
        for (const key of Object.keys(fields)) {
          fields[key].input.value = options[key];
          fields[key].output.textContent = options[key] + '%';
        }
        save();
        if (!lost) {
          rebuildGrid();
          draw();
        }
      };
      presets.append(button);
    }
    group.append(controls, presets);
    settings.append(group);
  }
  document.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType === 'touch' || !enabled || reduced.matches) return;
      pointer.tx = (((e.clientX / innerWidth) * 2 - 1) * options.response) / 100;
      pointer.ty = ((1 - (e.clientY / innerHeight) * 2) * options.response) / 100;
    },
    { passive: true },
  );
  document.addEventListener(
    'pointerleave',
    () => {
      pointer.tx = 0;
      pointer.ty = 0;
    },
    { passive: true },
  );
  addEventListener('resize', resize, { passive: true });
  document.addEventListener('visibilitychange', schedule);
  reduced.addEventListener('change', schedule);
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    lost = true;
    canvas.hidden = true;
    cancelAnimationFrame(raf);
  });
  canvas.addEventListener('webglcontextrestored', () => {
    try {
      lost = false;
      setup();
      resize();
      canvas.hidden = false;
      schedule();
    } catch {
      canvas.hidden = true;
    }
  });
  schedule();
})();
