import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Activity, ExternalLink, Pause, Play, Sparkles, AlertTriangle } from 'lucide-react';

export type BrainActivityState = 'idle' | 'processing' | 'new_intelligence' | 'high_priority';

export interface BrainIntelligenceNode {
    id: string;
    title: string;
    category: string;
    severity: 'low' | 'medium' | 'high' | 'critical';
    sourceName?: string;
    sourceUrl?: string;
    timestamp?: string;
    summary?: string;
}

interface QSimutronBrain3DProps {
    state: BrainActivityState;
    nodes: BrainIntelligenceNode[];
    onSelectNode?: (node: BrainIntelligenceNode) => void;
    onSimulateNode?: (node: BrainIntelligenceNode) => void;
}

const STATE_CONFIG: Record<
    BrainActivityState,
    { label: string; colorHex: number; badgeClass: string; pulseSpeed: number; particleSpeed: number }
> = {
    idle: {
        label: 'Idle · Monitoring',
        colorHex: 0x38bdf8,
        badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
        pulseSpeed: 0.8,
        particleSpeed: 0.004,
    },
    processing: {
        label: 'Processing · Ingesting Signals',
        colorHex: 0xa855f7,
        badgeClass: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
        pulseSpeed: 1.8,
        particleSpeed: 0.011,
    },
    new_intelligence: {
        label: 'New Intelligence Detected',
        colorHex: 0x10b981,
        badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
        pulseSpeed: 1.4,
        particleSpeed: 0.009,
    },
    high_priority: {
        label: 'High-Priority Alert',
        colorHex: 0xf43f5e,
        badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
        pulseSpeed: 2.3,
        particleSpeed: 0.015,
    },
};

function severityToColor(severity: BrainIntelligenceNode['severity']): number {
    switch (severity) {
        case 'critical':
            return 0xf43f5e;
        case 'high':
            return 0xf97316;
        case 'medium':
            return 0x38bdf8;
        default:
            return 0x10b981;
    }
}

export const QSimutronBrain3D: React.FC<QSimutronBrain3DProps> = ({
    state,
    nodes,
    onSelectNode,
    onSimulateNode,
}) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [selectedNode, setSelectedNode] = useState<BrainIntelligenceNode | null>(null);
    const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
        if (typeof window === 'undefined' || !window.matchMedia) return false;
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    });
    const [paused, setPaused] = useState<boolean>(false);

    const effectiveNodes = useMemo<BrainIntelligenceNode[]>(() => {
        if (nodes.length > 0) return nodes.slice(0, 28);
        return [
            {
                id: 'core-1',
                title: 'Global Market Baseline',
                category: 'macro',
                severity: 'low',
                summary: 'Awaiting live intelligence events from backend ingestion.',
            },
        ];
    }, [nodes]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container || reducedMotion) return;

        const width = container.clientWidth || 640;
        const height = container.clientHeight || 340;

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(48, width / height, 0.1, 100);
        camera.position.set(0, 0.3, 6.2);

        let renderer: THREE.WebGLRenderer;
        try {
            renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
        } catch {
            // Fallback gracefully if WebGL is unavailable
            return;
        }
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(width, height);
        container.innerHTML = '';
        container.appendChild(renderer.domElement);

        const brainGroup = new THREE.Group();
        scene.add(brainGroup);

        const cfg = STATE_CONFIG[state];

        // Ambient & point lighting
        scene.add(new THREE.AmbientLight(0xffffff, 0.7));
        const pointLight = new THREE.PointLight(cfg.colorHex, 2.2, 20);
        pointLight.position.set(3, 3, 4);
        scene.add(pointLight);

        // Outer translucent neural shell
        const shellGeo = new THREE.IcosahedronGeometry(2.15, 2);
        const shellMat = new THREE.MeshBasicMaterial({
            color: cfg.colorHex,
            wireframe: true,
            transparent: true,
            opacity: 0.12,
        });
        const shellMesh = new THREE.Mesh(shellGeo, shellMat);
        brainGroup.add(shellMesh);

        // Neural nodes arranged in a 3D brain-like ellipsoid
        const nodeMeshes: THREE.Mesh[] = [];
        const nodePositions: THREE.Vector3[] = [];
        const nodeGeo = new THREE.SphereGeometry(0.095, 16, 16);

        effectiveNodes.forEach((n, idx) => {
            const phi = Math.acos(1 - (2 * (idx + 0.5)) / effectiveNodes.length);
            const theta = Math.PI * (1 + Math.sqrt(5)) * (idx + 0.5);
            const r = 1.35 + (idx % 3) * 0.25;
            const x = r * Math.sin(phi) * Math.cos(theta) * 1.15;
            const y = r * Math.cos(phi) * 0.85;
            const z = r * Math.sin(phi) * Math.sin(theta) * 0.95;

            const pos = new THREE.Vector3(x, y, z);
            nodePositions.push(pos);

            const mat = new THREE.MeshStandardMaterial({
                color: severityToColor(n.severity),
                emissive: severityToColor(n.severity),
                emissiveIntensity: n.severity === 'critical' || n.severity === 'high' ? 0.9 : 0.45,
                roughness: 0.25,
                metalness: 0.2,
            });
            const mesh = new THREE.Mesh(nodeGeo, mat);
            mesh.position.copy(pos);
            mesh.userData = { node: n };
            brainGroup.add(mesh);
            nodeMeshes.push(mesh);
        });

        // Synaptic connections between nearby nodes
        const connections: Array<{ from: THREE.Vector3; to: THREE.Vector3 }> = [];
        const linePositions: number[] = [];
        for (let i = 0; i < nodePositions.length; i++) {
            for (let j = i + 1; j < nodePositions.length; j++) {
                if (nodePositions[i].distanceTo(nodePositions[j]) < 1.65) {
                    connections.push({ from: nodePositions[i], to: nodePositions[j] });
                    linePositions.push(
                        nodePositions[i].x,
                        nodePositions[i].y,
                        nodePositions[i].z,
                        nodePositions[j].x,
                        nodePositions[j].y,
                        nodePositions[j].z
                    );
                }
            }
        }

        const lineGeo = new THREE.BufferGeometry();
        lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
        const lineMat = new THREE.LineBasicMaterial({
            color: cfg.colorHex,
            transparent: true,
            opacity: 0.28,
        });
        brainGroup.add(new THREE.LineSegments(lineGeo, lineMat));

        // Moving intelligence signal particles along connections
        const particleCount = Math.min(connections.length * 2, 48);
        const particleGeo = new THREE.SphereGeometry(0.032, 8, 8);
        const particleMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
        const particles: Array<{ mesh: THREE.Mesh; connIdx: number; t: number }> = [];

        for (let i = 0; i < particleCount; i++) {
            const connIdx = i % Math.max(1, connections.length);
            const pMesh = new THREE.Mesh(particleGeo, particleMat);
            brainGroup.add(pMesh);
            particles.push({ mesh: pMesh, connIdx, t: Math.random() });
        }

        // Raycaster for interactive node selection
        const raycaster = new THREE.Raycaster();
        const pointer = new THREE.Vector2();

        const handleClick = (ev: MouseEvent) => {
            const rect = renderer.domElement.getBoundingClientRect();
            pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
            pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
            raycaster.setFromCamera(pointer, camera);
            const hits = raycaster.intersectObjects(nodeMeshes, false);
            if (hits.length > 0) {
                const hitNode = hits[0].object.userData?.node as BrainIntelligenceNode | undefined;
                if (hitNode) {
                    setSelectedNode(hitNode);
                    onSelectNode?.(hitNode);
                }
            }
        };
        renderer.domElement.addEventListener('click', handleClick);

        // Responsive resize
        const resizeObserver = new ResizeObserver((entries) => {
            for (const entry of entries) {
                const w = entry.contentRect.width;
                const h = entry.contentRect.height;
                if (w > 0 && h > 0) {
                    camera.aspect = w / h;
                    camera.updateProjectionMatrix();
                    renderer.setSize(w, h);
                }
            }
        });
        resizeObserver.observe(container);

        let frameId = 0;
        let clock = 0;
        const animate = () => {
            frameId = requestAnimationFrame(animate);
            if (!paused) {
                clock += 0.016 * cfg.pulseSpeed;
                brainGroup.rotation.y += 0.0028;
                brainGroup.rotation.x = Math.sin(clock * 0.35) * 0.08;
                shellMesh.scale.setScalar(1 + Math.sin(clock) * 0.015);

                for (const p of particles) {
                    if (connections.length === 0) break;
                    p.t = (p.t + cfg.particleSpeed) % 1;
                    const conn = connections[p.connIdx];
                    p.mesh.position.lerpVectors(conn.from, conn.to, p.t);
                }
            }
            renderer.render(scene, camera);
        };
        animate();

        return () => {
            cancelAnimationFrame(frameId);
            resizeObserver.disconnect();
            renderer.domElement.removeEventListener('click', handleClick);
            nodeGeo.dispose();
            shellGeo.dispose();
            shellMat.dispose();
            lineGeo.dispose();
            lineMat.dispose();
            particleGeo.dispose();
            particleMat.dispose();
            renderer.dispose();
        };
    }, [effectiveNodes, state, reducedMotion, paused, onSelectNode]);

    const cfg = STATE_CONFIG[state];

    return (
        <div className="rounded-xl border border-white/10 bg-slate-950/70 backdrop-blur-md p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-sky-400" />
                    <h3 className="text-sm font-semibold text-white">Q-Simutron 3D Intelligence Brain</h3>
                    <span className={`text-[11px] px-2 py-0.5 rounded-full border ${cfg.badgeClass}`}>
                        {cfg.label}
                    </span>
                </div>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => setPaused((p) => !p)}
                        className="text-xs px-2.5 py-1 rounded-md border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10 flex items-center gap-1"
                    >
                        {paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                        {paused ? 'Resume' : 'Pause'}
                    </button>
                    <button
                        type="button"
                        onClick={() => setReducedMotion((r) => !r)}
                        className="text-xs px-2.5 py-1 rounded-md border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10"
                    >
                        {reducedMotion ? '3D View' : 'Reduced Motion'}
                    </button>
                </div>
            </div>

            {reducedMotion ? (
                <div className="rounded-lg border border-white/10 bg-slate-900/70 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-72 overflow-y-auto">
                    {effectiveNodes.map((n) => (
                        <button
                            key={n.id}
                            type="button"
                            onClick={() => {
                                setSelectedNode(n);
                                onSelectNode?.(n);
                            }}
                            className="text-left p-2.5 rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 transition"
                        >
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-medium text-white truncate">{n.title}</span>
                                <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-white/10 text-slate-300">
                                    {n.severity}
                                </span>
                            </div>
                            <div className="text-[11px] text-slate-400 mt-1">{n.category}</div>
                        </button>
                    ))}
                </div>
            ) : (
                <div
                    ref={containerRef}
                    className="w-full h-72 sm:h-80 rounded-lg overflow-hidden bg-gradient-to-b from-slate-900/80 to-slate-950/90 cursor-pointer"
                    aria-label="Interactive 3D Q-Simutron Intelligence Brain"
                />
            )}

            {selectedNode && (
                <div className="mt-3 p-3 rounded-lg border border-white/10 bg-white/5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                        <div className="flex items-center gap-2">
                            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                            <span className="text-xs font-semibold text-white">{selectedNode.title}</span>
                            <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-white/10 text-slate-300">
                                {selectedNode.severity}
                            </span>
                        </div>
                        {selectedNode.summary && (
                            <p className="text-xs text-slate-300 mt-1">{selectedNode.summary}</p>
                        )}
                        <div className="flex flex-wrap items-center gap-3 mt-1.5 text-[11px] text-slate-400">
                            <span>Category: {selectedNode.category}</span>
                            {selectedNode.sourceName && <span>Source: {selectedNode.sourceName}</span>}
                            {selectedNode.timestamp && (
                                <span>{new Date(selectedNode.timestamp).toLocaleString()}</span>
                            )}
                            {selectedNode.sourceUrl && (
                                <a
                                    href={selectedNode.sourceUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-sky-400 hover:underline inline-flex items-center gap-1"
                                >
                                    Verify Source <ExternalLink className="w-3 h-3" />
                                </a>
                            )}
                        </div>
                    </div>
                    {onSimulateNode && (
                        <button
                            type="button"
                            onClick={() => onSimulateNode(selectedNode)}
                            className="shrink-0 text-xs px-3 py-1.5 rounded-md bg-sky-500/20 border border-sky-500/40 text-sky-200 hover:bg-sky-500/30 flex items-center gap-1.5"
                        >
                            <Activity className="w-3.5 h-3.5" /> Simulate Impact
                        </button>
                    )}
                </div>
            )}
        </div>
    );
};
