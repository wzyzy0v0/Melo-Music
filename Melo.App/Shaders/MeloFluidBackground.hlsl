// Melo-Music v2.0 — Immersive Fluid Background Pixel Shader (Win2D D2D1)
// One mode per compiled .cso (MELO_MODE 0..5): ps_4_0_level_9_3 has only 32
// constant registers and no dynamic flow control, so all six modes cannot
// live in a single shader. compile_shaders.ps1 builds MeloFluidBackground{0..5}.cso.
#ifndef MELO_MODE
#define MELO_MODE 0
#endif

#define D2D_INPUT_COUNT 1
#define D2D_INPUT0_COMPLEX
#define D2D_REQUIRES_SCENE_POSITION

#include "d2d1effecthelpers.hlsli"

cbuffer constants : register(b0)
{
    float  u_time;
    float  _padMode;
    float  u_hasCover;
    float  _pad0;
    float2 u_res;
    float2 u_coverSize;
    float3 u_base;
    float  _pad2;
    float3 u_c0;
    float  _pad3;
    float3 u_c1;
    float  _pad4;
    float3 u_c2;
    float  _pad5;
    float3 u_c3;
    float  _pad6;
};

float hash21(float2 p) { p = frac(p * float2(123.34, 456.21)); p += dot(p, p + 45.32); return frac(p.x * p.y); }

float noise(float2 p)
{
    float2 i = floor(p), f = frac(p);
    f = f * f * (3.0 - 2.0 * f);
    return lerp(lerp(hash21(i), hash21(i + float2(1.0, 0.0)), f.x),
                lerp(hash21(i + float2(0.0, 1.0)), hash21(i + float2(1.0, 1.0)), f.x), f.y);
}

// 2 octaves only: ps_4_0_level_9_3 allows 512 arithmetic instruction slots,
// and renderFluid calls fbm 5 times. 4 octaves compiled to 1013 slots.
float fbm(float2 p)
{
    float2x2 rot = float2x2(0.80, 0.60, -0.60, 0.80);
    float v = 0.5 * noise(p);
    p = mul(p, rot) * 2.02 + float2(1.7, 9.2);
    v += 0.25 * noise(p);
    return v * 1.3333;
}

float3 renderSoftFlow(float2 uv, float t)
{
    float2 aspect = float2(u_res.x / max(1.0, u_res.y), 1.0);
    float2 p = uv * aspect;
    float2 pf = p + float2(sin(p.y * 2.1 + t * 0.36) * 0.08, cos(p.x * 1.9 - t * 0.32) * 0.08);
    float2 o0 = float2(0.26 + 0.25 * sin(t * 0.45 + 0.2), 0.32 + 0.24 * cos(t * 0.35 + 0.8)) * aspect;
    float2 o1 = float2(0.74 + 0.23 * cos(t * 0.40 + 1.4), 0.66 + 0.24 * sin(t * 0.52 + 0.4)) * aspect;
    float2 o2 = float2(0.68 + 0.22 * sin(t * 0.58 + 2.6), 0.26 + 0.22 * cos(t * 0.48 + 2.1)) * aspect;
    float2 o3 = float2(0.30 + 0.22 * cos(t * 0.50 + 3.8), 0.74 + 0.20 * sin(t * 0.42 + 3.1)) * aspect;

    float3 col = u_base * 0.86;
    col = 1.0 - (1.0 - col) * (1.0 - clamp(u_c0 * 1.24 * exp(-dot(pf - o0, pf - o0) * 2.45) * 0.90, 0.0, 0.92));
    col = 1.0 - (1.0 - col) * (1.0 - clamp(u_c1 * 1.22 * exp(-dot(pf - o1, pf - o1) * 2.25) * 0.86, 0.0, 0.92));
    col = 1.0 - (1.0 - col) * (1.0 - clamp(u_c2 * 1.22 * exp(-dot(pf - o2, pf - o2) * 2.75) * 0.82, 0.0, 0.92));
    col = 1.0 - (1.0 - col) * (1.0 - clamp(u_c3 * 1.18 * exp(-dot(pf - o3, pf - o3) * 2.60) * 0.76, 0.0, 0.92));
    return col;
}

float3 renderFluid(float2 uv, float t)
{
    float2 p = uv * 2.0 - 1.0; p.x *= u_res.x / max(1.0, u_res.y);
    float2 q = float2(fbm(p * 1.15 + float2(t * 0.14, -t * 0.11)), fbm(p * 1.15 + float2(-t * 0.12 + 3.2, t * 0.15 + 1.4)));
    float2 r = float2(fbm(p * 1.45 + 1.9 * q + float2(1.7, 9.2) + t * 0.09), fbm(p * 1.45 + 1.9 * q + float2(8.3, 2.8) - t * 0.08));
    float f = fbm(p * 1.35 + 1.65 * r);
    float3 col = lerp(u_base * 0.9, u_c0, smoothstep(0.12, 0.68, f));
    col = lerp(col, u_c1, smoothstep(0.18, 0.82, length(q) * 0.85));
    col = lerp(col, lerp(u_c2, u_c3, r.y), smoothstep(0.25, 0.88, r.x));
    return col;
}

float3 renderAurora(float2 uv, float t)
{
    float3 col = u_base * 0.78;
    [unroll]
    for (int i = 0; i < 4; i++)
    {
        float fi = (float)i, freq = 2.6 + fi * 0.65;
        float wave = sin(uv.x * freq + t * (0.42 + fi * 0.11) + fi * 1.9) * 0.11
                   + cos(uv.x * (freq * 0.55) - t * 0.28 + fi * 2.4) * 0.06
                   + (noise(float2(uv.x * 3.5 + t * 0.18, fi * 4.1)) - 0.5) * 0.08;
        float cy = 0.24 + fi * 0.18 + wave;
        float core = exp(-abs(uv.y - cy) * 18.0);
        float trail = exp(-max(0.0, uv.y - cy) * 5.2) * smoothstep(cy - 0.06, cy + 0.02, uv.y);
        float shimmer = 0.75 + 0.25 * sin(uv.x * 16.0 + t * 1.1 + fi * 3.0);
        float3 bandCol = (i == 0) ? u_c0 : ((i == 1) ? u_c1 : ((i == 2) ? u_c2 : u_c3));
        col += bandCol * (core * 0.52 + trail * 0.34) * shimmer;
    }
    return col;
}

float3 renderGradient(float2 uv, float t);

float3 renderCoverMesh(float2 uv, float t)
{
    if (u_hasCover < 0.5) return renderGradient(uv, t);
    float2 p = uv - 0.5;
    float ang = t * 0.12 + length(p) * 1.1;
    float ca = cos(ang), sa = sin(ang);
    float2 rotP = float2(ca * p.x - sa * p.y, sa * p.x + ca * p.y);
    float2 warp = float2(sin(rotP.y * 4.2 + t * 0.38) * 0.085 + cos(rotP.x * 3.1 - t * 0.26) * 0.055,
                         cos(rotP.x * 4.0 - t * 0.34) * 0.085 + sin(rotP.y * 3.3 + t * 0.29) * 0.055);
    float2 texDim = max(u_coverSize, float2(1.0, 1.0));
    float2 s0 = clamp(0.5 + rotP * 0.68 + warp, 0.04, 0.96) * texDim;
    float2 s1 = clamp(0.5 + rotP * 0.62 - warp * 0.8 + float2(0.06, -0.05), 0.04, 0.96) * texDim;
    float2 s2 = clamp(0.5 + rotP * 0.74 + warp * 0.5 + float2(-0.06, 0.05), 0.04, 0.96) * texDim;
    float2 s3 = clamp(0.5 + p * 0.72 + warp * 0.6, 0.04, 0.96) * texDim;
    float3 texCol = D2DSampleInputAtPosition(0, s0).rgb * 0.34
                  + D2DSampleInputAtPosition(0, s1).rgb * 0.24
                  + D2DSampleInputAtPosition(0, s2).rgb * 0.22
                  + D2DSampleInputAtPosition(0, s3).rgb * 0.20;
    float luma = dot(texCol, float3(0.299, 0.587, 0.114));
    texCol = lerp(float3(luma, luma, luma), texCol, 1.32);
    return lerp(u_base * 0.72, texCol * 0.66, 0.82);
}

float3 renderParticles(float2 uv, float t)
{
    float2 p = uv * 2.0 - 1.0; p.x *= u_res.x / max(1.0, u_res.y);
    float3 col = lerp(u_base * 0.85, u_c0 * 0.65, smoothstep(-1.1, 1.1, p.x * 0.5 + p.y * 0.4));
    col = lerp(col, u_c1 * 0.58, smoothstep(-0.9, 1.2, -p.x * 0.45 + p.y * 0.55) * 0.7);
    [unroll]
    for (int layer = 0; layer < 3; layer++)
    {
        float fl = (float)layer;
        float2 gUv = p * (4.2 + fl * 3.1);
        gUv.y -= t * (0.22 + fl * 0.14); gUv.x += sin(t * 0.25 + fl * 2.1) * 0.45;
        float2 id = floor(gUv), f = frac(gUv) - 0.5;
        float rnd = hash21(id + fl * 17.3);
        if (rnd > 0.42)
        {
            float2 off = float2(sin(rnd * 62.8 + t * 0.7) * 0.28, cos(rnd * 91.2 + t * 0.6) * 0.28);
            float d = length(f - off);
            float rad = (0.045 + frac(rnd * 13.7) * 0.085) * (1.25 - fl * 0.22);
            float twinkle = 0.55 + 0.45 * sin(t * (1.8 + frac(rnd * 5.3) * 2.0) + rnd * 40.0);
            float3 pCol = (fmod(abs(id.x + id.y + fl), 2.0) < 1.0) ? lerp(u_c0, float3(1,1,1), 0.55) : lerp(u_c2, float3(1,1,1), 0.55);
            col += pCol * (smoothstep(rad, rad * 0.15, d) * 0.72 + exp(-d * (7.5 + fl * 2.2)) * 0.42) * twinkle * (0.85 - fl * 0.16);
        }
    }
    return col;
}

float3 renderGradient(float2 uv, float t)
{
    float a = t * 0.22;
    float2 cA = float2(0.28 + 0.16 * sin(a), 0.30 + 0.14 * cos(a * 0.8));
    float2 cB = float2(0.74 - 0.16 * cos(a * 0.9), 0.72 - 0.14 * sin(a * 0.7));
    float3 col = lerp(u_base * 0.88, u_c0 * 0.88, clamp(exp(-length(uv - cA) * 1.85) * 0.85, 0.0, 0.85));
    return lerp(col, u_c1 * 0.85, clamp(exp(-length(uv - cB) * 1.95) * 0.78, 0.0, 0.78));
}

D2D_PS_ENTRY(main)
{
    float2 scenePos = D2DGetScenePosition().xy;
    float2 uv = saturate(scenePos / max(u_res, float2(1.0, 1.0)));
#if MELO_MODE == 1
    float3 col = renderFluid(uv, u_time);
#elif MELO_MODE == 2
    float3 col = renderAurora(uv, u_time);
#elif MELO_MODE == 3
    float3 col = renderCoverMesh(uv, u_time);
#elif MELO_MODE == 4
    float3 col = renderParticles(uv, u_time);
#elif MELO_MODE == 5
    float3 col = renderGradient(uv, u_time);
#else
    float3 col = renderSoftFlow(uv, u_time);
#endif
    // Keep cover uniforms in cbuffer reflection for every mode; otherwise fxc
    // strips them and Win2D Properties[...] assignment throws at runtime.
#if MELO_MODE != 1
    col *= 1.0 + (u_hasCover + u_coverSize.x + u_coverSize.y) * 1e-7;
#endif
    float vig = 1.0 - smoothstep(0.45, 1.35, length((uv - 0.5) * float2(1.15, 1.05)));
    col *= lerp(0.74, 1.0, vig);
#if MELO_MODE == 1
    return float4(saturate(col), 1.0);
#else
    return float4(saturate(col + (hash21(scenePos + frac(u_time) * 100.0) - 0.5) * 0.022), 1.0);
#endif
}
