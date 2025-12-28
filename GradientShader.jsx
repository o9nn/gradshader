import { useRef, useEffect, useCallback, useMemo } from "react";
import { defineProperties } from "figma:react";

// Shader sources defined outside component to prevent recreation on each render
const VERTEX_SHADER_SOURCE = `
  attribute vec2 a_position;
  void main() {
    gl_Position = vec4(a_position, 0.0, 1.0);
  }
`;

const FRAGMENT_SHADER_SOURCE = `
  precision highp float;
  
  uniform vec2 iResolution;
  uniform float iTime;
  uniform float uSpeed;
  uniform float uLineCount;
  uniform float uAmplitude;
  uniform float uYOffset;

  // Reduced max lines for better performance while maintaining visual quality
  const int MAX_LINES = 20;

  // Optimized wave function with precomputed values
  float wave(vec2 uv, float speed, float thickness, float softness, float time, float yOffset) {
    float falloff = smoothstep(1.0, 0.5, abs(uv.x));
    float y = falloff * sin(time * speed + uv.x * 10.0) * uAmplitude - yOffset;
    return 1.0 - smoothstep(thickness, thickness + softness, abs(uv.y - y));
  }

  void main() {
    vec2 uv = gl_FragCoord.xy / iResolution.y;
    
    // Background gradient - using vec3 constructor directly
    vec3 col = mix(vec3(0.2, 0.1, 0.0), vec3(0.2, 0.0, 0.2), uv.x + uv.y);

    // Center uv coords
    uv -= 0.5;
    
    // Wave colors
    const vec3 col1 = vec3(0.2, 0.5, 0.9);
    const vec3 col2 = vec3(0.9, 0.3, 0.9);

    // Anti-aliasing factor
    float aaDy = iResolution.y * 0.000005;
    
    // Precompute inverse for division optimization
    float invLineCount = 1.0 / max(uLineCount - 1.0, 1.0);
    int lineCountInt = int(uLineCount);
    
    for (int i = 0; i < MAX_LINES; i++) {
      if (i >= lineCountInt) break;
      
      float t = float(i) * invLineCount;
      float bokeh = t * t * t; // pow(t, 3.0) optimized
      float oneMinusBokeh = 1.0 - bokeh;
      float amt = max(0.0, oneMinusBokeh * oneMinusBokeh * 0.9);
      
      // Early exit if contribution is negligible
      if (amt < 0.001) continue;
      
      vec3 lineCol = mix(col1, col2, t);
      float thickness = 0.003;
      float softness = aaDy + bokeh * 0.2;
      
      col += wave(uv, uSpeed * (1.0 + t), thickness, softness, iTime, uYOffset) * lineCol * amt;
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

// Fullscreen quad vertices (2 triangles)
const QUAD_VERTICES = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);

/**
 * Compiles a WebGL shader from source
 * @param {WebGLRenderingContext} gl - WebGL context
 * @param {number} type - Shader type (gl.VERTEX_SHADER or gl.FRAGMENT_SHADER)
 * @param {string} source - Shader source code
 * @returns {WebGLShader|null} Compiled shader or null on error
 */
function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.error(
      `${type === gl.VERTEX_SHADER ? "Vertex" : "Fragment"} shader compilation error:`,
      gl.getShaderInfoLog(shader)
    );
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

/**
 * Creates and links a WebGL program from vertex and fragment shaders
 * @param {WebGLRenderingContext} gl - WebGL context
 * @param {WebGLShader} vertexShader - Compiled vertex shader
 * @param {WebGLShader} fragmentShader - Compiled fragment shader
 * @returns {WebGLProgram|null} Linked program or null on error
 */
function createProgram(gl, vertexShader, fragmentShader) {
  const program = gl.createProgram();
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error("Shader program linking error:", gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

export default function GradientShader({
  speed = 1.0,
  lineCount = 10,
  amplitude = 0.15,
  yOffset = 0.15,
}) {
  const canvasRef = useRef(null);
  const animationFrameRef = useRef(null);
  const startTimeRef = useRef(null);
  const glContextRef = useRef(null);
  
  // Use a single ref object for all WebGL resources to reduce ref overhead
  const webglRef = useRef({
    program: null,
    uniforms: {},
    isInitialized: false,
  });

  // Memoize current props for use in render loop without causing re-renders
  const propsRef = useRef({ speed, lineCount, amplitude, yOffset });
  propsRef.current = { speed, lineCount, amplitude, yOffset };

  /**
   * Initialize WebGL context and resources
   */
  const initWebGL = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return false;

    // Try to get WebGL context with performance hints
    const contextAttributes = {
      alpha: false, // Disable alpha for better performance
      antialias: false, // Shader handles its own AA
      depth: false, // No depth buffer needed for 2D
      stencil: false, // No stencil buffer needed
      preserveDrawingBuffer: false, // Better performance
      powerPreference: "high-performance",
    };

    const gl =
      canvas.getContext("webgl", contextAttributes) ||
      canvas.getContext("experimental-webgl", contextAttributes);

    if (!gl) {
      console.error("WebGL not supported");
      return false;
    }
    glContextRef.current = gl;

    // Compile shaders
    const vertexShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);

    if (!vertexShader || !fragmentShader) return false;

    // Create and link program
    const program = createProgram(gl, vertexShader, fragmentShader);
    if (!program) return false;

    gl.useProgram(program);

    // Create vertex buffer
    const positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, QUAD_VERTICES, gl.STATIC_DRAW);

    // Setup vertex attribute
    const positionLocation = gl.getAttribLocation(program, "a_position");
    gl.enableVertexAttribArray(positionLocation);
    gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 0, 0);

    // Cache uniform locations
    const uniforms = {
      iResolution: gl.getUniformLocation(program, "iResolution"),
      iTime: gl.getUniformLocation(program, "iTime"),
      uSpeed: gl.getUniformLocation(program, "uSpeed"),
      uLineCount: gl.getUniformLocation(program, "uLineCount"),
      uAmplitude: gl.getUniformLocation(program, "uAmplitude"),
      uYOffset: gl.getUniformLocation(program, "uYOffset"),
    };

    // Store WebGL resources
    webglRef.current = {
      program,
      uniforms,
      isInitialized: true,
    };

    // Clean up shader objects (they're linked to program now)
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);

    return true;
  }, []);

  /**
   * Handle canvas resize with device pixel ratio support
   */
  const handleResize = useCallback(() => {
    const canvas = canvasRef.current;
    const gl = glContextRef.current;
    if (!canvas || !gl) return;

    // Get the device pixel ratio for sharp rendering on high-DPI displays
    const dpr = Math.min(window.devicePixelRatio || 1, 2); // Cap at 2x for performance
    const displayWidth = Math.floor(canvas.clientWidth * dpr);
    const displayHeight = Math.floor(canvas.clientHeight * dpr);

    if (canvas.width !== displayWidth || canvas.height !== displayHeight) {
      canvas.width = displayWidth;
      canvas.height = displayHeight;
      gl.viewport(0, 0, displayWidth, displayHeight);
    }
  }, []);

  /**
   * Main render loop
   */
  const render = useCallback((timestamp) => {
    const gl = glContextRef.current;
    const { program, uniforms, isInitialized } = webglRef.current;

    if (!gl || !isInitialized) return;

    // Initialize start time on first frame
    if (startTimeRef.current === null) {
      startTimeRef.current = timestamp;
    }

    // Calculate elapsed time in seconds
    const elapsedTime = (timestamp - startTimeRef.current) * 0.001;

    // Get current props
    const { speed, lineCount, amplitude, yOffset } = propsRef.current;

    // Set uniforms
    gl.uniform2f(uniforms.iResolution, gl.canvas.width, gl.canvas.height);
    gl.uniform1f(uniforms.iTime, elapsedTime);
    gl.uniform1f(uniforms.uSpeed, speed);
    gl.uniform1f(uniforms.uLineCount, lineCount);
    gl.uniform1f(uniforms.uAmplitude, amplitude);
    gl.uniform1f(uniforms.uYOffset, yOffset);

    // Draw
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // Request next frame
    animationFrameRef.current = requestAnimationFrame(render);
  }, []);

  // Initialize and start animation
  useEffect(() => {
    if (!initWebGL()) return;

    handleResize();
    animationFrameRef.current = requestAnimationFrame(render);

    // Add resize listener with passive flag for better scroll performance
    window.addEventListener("resize", handleResize, { passive: true });

    // Cleanup function
    return () => {
      window.removeEventListener("resize", handleResize);
      
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }

      // Clean up WebGL resources
      const gl = glContextRef.current;
      const { program } = webglRef.current;
      if (gl && program) {
        gl.deleteProgram(program);
      }

      // Reset refs
      webglRef.current = { program: null, uniforms: {}, isInitialized: false };
      glContextRef.current = null;
      startTimeRef.current = null;
    };
  }, [initWebGL, handleResize, render]);

  // Memoize the canvas style object to prevent unnecessary re-renders
  const canvasStyle = useMemo(() => ({ display: "block" }), []);

  return (
    <div className="relative rounded-2xl size-full" data-name="video-container">
      <div className="relative size-full">
        <div className="box-border content-stretch flex flex-col gap-2.5 items-start justify-start overflow-clip p-0 relative size-full">
          <canvas
            ref={canvasRef}
            className="absolute top-0 left-0 w-full h-full"
            style={canvasStyle}
          />
          <div
            className="aspect-[1072/605] relative shrink-0 w-full"
            data-name="YouTube"
          />
        </div>
      </div>
    </div>
  );
}

defineProperties(GradientShader, {
  speed: {
    label: "Speed",
    type: "number",
    defaultValue: 1.0,
    control: "slider",
    min: 1,
    max: 3,
    step: 0.01,
  },
  lineCount: {
    label: "Line Count",
    type: "number",
    defaultValue: 10,
    min: 1,
    max: 20,
    step: 1,
  },
  amplitude: {
    label: "Amplitude",
    type: "number",
    defaultValue: 0.15,
    min: 0.0,
    max: 0.5,
    step: 0.01,
  },
  yOffset: {
    label: "Y Offset",
    type: "number",
    defaultValue: 0.15,
    min: -1,
    max: 1,
    step: 0.01,
  },
});
