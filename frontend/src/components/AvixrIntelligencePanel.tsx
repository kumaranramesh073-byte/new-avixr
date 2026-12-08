import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Play, Check, X, Trash2, Brain, Sparkles, Loader2, AlertCircle } from 'lucide-react';
import { useToastStore } from '../store/toastStore';
import {
    listMemoriesApi,
    createMemoryApi,
    confirmMemoryApi,
    deleteMemoryApi,
    interpretActionApi,
    confirmActionApi,
    cancelActionApi,
    synthesizeSpeechApi,
    transcribeAudioApi,
    type AvixrMemoryItem,
} from '../api/client';

export default function AvixrIntelligencePanel() {
    const addToast = useToastStore((s) => s.addToast);
    const [memories, setMemories] = useState<AvixrMemoryItem[]>([]);
    const [newMemory, setNewMemory] = useState('');
    const [commandText, setCommandText] = useState('');
    const [recording, setRecording] = useState(false);
    const [transcribing, setTranscribing] = useState(false);
    const [interpreting, setInterpreting] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const [preview, setPreview] = useState<Awaited<ReturnType<typeof interpretActionApi>> | null>(null);
    const [execResult, setExecResult] = useState<Record<string, unknown> | null>(null);
    const recorderRef = useRef<MediaRecorder | null>(null);

    const loadMemories = async () => {
        try {
            const res = await listMemoriesApi();
            setMemories(res.memories ?? []);
        } catch {
            // Unauthenticated or offline
        }
    };

    useEffect(() => {
        void loadMemories();
    }, []);

    const handleSaveMemory = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!newMemory.trim()) return;
        setErrorMsg(null);
        try {
            const res = await createMemoryApi({ category: 'user', content: newMemory.trim() });
            setMemories((prev) => [res.memory, ...prev]);
            setNewMemory('');
            addToast('Memory saved', 'success');
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to save memory';
            setErrorMsg(msg);
            addToast(msg, 'error');
        }
    };

    const handleInterpret = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!commandText.trim() || interpreting) return;
        setErrorMsg(null);
        setExecResult(null);
        setInterpreting(true);
        try {
            const res = await interpretActionApi(commandText.trim());
            setPreview(res);
            if (!res.requiresConfirmation && res.executionResult) {
                setExecResult(res.executionResult);
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Could not interpret command';
            setErrorMsg(msg);
            addToast(msg, 'error');
        } finally {
            setInterpreting(false);
        }
    };

    const handleConfirm = async () => {
        if (!preview?.confirmationId || confirming) return;
        setErrorMsg(null);
        setConfirming(true);
        try {
            const res = await confirmActionApi(preview.confirmationId, preview.actionId, preview.parameters);
            setExecResult(res.result);
            setPreview(null);
            addToast('Action executed', 'success');
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Confirmation failed';
            setErrorMsg(msg);
            addToast(msg, 'error');
        } finally {
            setConfirming(false);
        }
    };

    const handleCancel = async () => {
        if (!preview?.confirmationId || confirming) return;
        setErrorMsg(null);
        setConfirming(true);
        try {
            await cancelActionApi(preview.confirmationId);
            setPreview(null);
            addToast('Action cancelled', 'info');
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Cancel failed';
            setErrorMsg(msg);
            addToast(msg, 'error');
        } finally {
            setConfirming(false);
        }
    };

    const toggleMic = async () => {
        if (transcribing) return;
        if (recording && recorderRef.current) {
            recorderRef.current.stop();
            setRecording(false);
            return;
        }
        setErrorMsg(null);
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const chunks: BlobPart[] = [];
            const recorder = new MediaRecorder(stream);
            recorderRef.current = recorder;
            recorder.ondataavailable = (ev) => {
                if (ev.data.size > 0) chunks.push(ev.data);
            };
            recorder.onstop = async () => {
                stream.getTracks().forEach((t) => t.stop());
                if (chunks.length > 0) {
                    setTranscribing(true);
                    try {
                        const blob = new Blob(chunks, { type: 'audio/webm' });
                        const stt = await transcribeAudioApi(blob);
                        setCommandText(stt.transcript);
                        addToast('Transcript ready — review before running', 'success');
                    } catch (err) {
                        const msg = err instanceof Error ? err.message : 'Speech-to-text failed';
                        setErrorMsg(msg);
                        addToast(msg, 'error');
                    } finally {
                        setTranscribing(false);
                    }
                }
            };
            recorder.start();
            setRecording(true);
        } catch {
            const msg = 'Microphone permission denied or unavailable';
            setErrorMsg(msg);
            addToast(msg, 'error');
        }
    };

    const handleSpeak = async (text: string) => {
        try {
            const res = await synthesizeSpeechApi(text);
            const audio = new Audio(`data:${res.mimeType};base64,${res.audioBase64}`);
            await audio.play();
        } catch (err) {
            addToast(err instanceof Error ? err.message : 'TTS unavailable', 'error');
        }
    };

    return (
        <div className="card" data-testid="avixr-intelligence-panel" style={{ padding: 24, marginTop: 24 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
                <Brain size={18} />
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
                    AVIXR Intelligence — Memory, Voice & Natural-Language Actions
                </h3>
            </div>

            {errorMsg && (
                <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 10, marginBottom: 12, borderRadius: 6, background: '#fef2f2', color: '#b91c1c', fontSize: 12 }}>
                    <AlertCircle size={14} /> {errorMsg}
                </div>
            )}

            <form onSubmit={handleInterpret} style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
                <button type="button" className="btn btn-secondary" onClick={toggleMic} disabled={transcribing} aria-label="Toggle microphone">
                    {transcribing ? <Loader2 size={15} className="animate-spin" /> : recording ? <MicOff size={15} /> : <Mic size={15} />}
                </button>
                <input
                    className="input"
                    style={{ flex: 1 }}
                    placeholder='Try: "Simulate a 10% increase in raw material costs"'
                    value={commandText}
                    onChange={(e) => setCommandText(e.target.value)}
                />
                <button type="submit" className="btn btn-primary" disabled={interpreting || !commandText.trim()} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {interpreting ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                    {interpreting ? 'Interpreting...' : 'Interpret'}
                </button>
            </form>

            {preview && (
                <div data-testid="action-preview" style={{ padding: 12, border: '1px solid var(--qs-gray-200)', borderRadius: 8, marginBottom: 16 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                        {preview.actionId} <span style={{ opacity: 0.7 }}>({preview.riskLevel})</span>
                    </div>
                    <div style={{ fontSize: 12, margin: '6px 0' }}>{preview.description}</div>
                    <pre style={{ fontSize: 11, margin: '6px 0' }}>{JSON.stringify(preview.parameters)}</pre>
                    {preview.requiresConfirmation && (
                        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                            <button className="btn btn-primary" onClick={handleConfirm} disabled={confirming}>
                                <Check size={13} /> {confirming ? 'Executing...' : 'Confirm'}
                            </button>
                            <button className="btn btn-secondary" onClick={handleCancel} disabled={confirming}>
                                <X size={13} /> Cancel
                            </button>
                        </div>
                    )}
                </div>
            )}

            {execResult && (
                <div data-testid="action-result" style={{ padding: 12, background: 'var(--qs-gray-50)', borderRadius: 8, marginBottom: 16, fontSize: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong>Execution Result</strong>
                        <button className="btn btn-secondary" onClick={() => handleSpeak(JSON.stringify(execResult))}>
                            <Play size={12} /> Speak
                        </button>
                    </div>
                    <pre style={{ marginTop: 6 }}>{JSON.stringify(execResult, null, 2)}</pre>
                </div>
            )}

            <form onSubmit={handleSaveMemory} style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                <input
                    className="input"
                    style={{ flex: 1 }}
                    placeholder="Save persistent working context..."
                    value={newMemory}
                    onChange={(e) => setNewMemory(e.target.value)}
                />
                <button type="submit" className="btn btn-secondary">Save Memory</button>
            </form>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {memories.map((m) => (
                    <div key={m.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, padding: 8, border: '1px solid var(--qs-gray-200)', borderRadius: 6 }}>
                        <div>
                            <span style={{ fontWeight: 600 }}>[{m.category}]</span> {m.content}{' '}
                            <span style={{ opacity: 0.6 }}>({m.verificationStatus}, {Math.round(m.confidence * 100)}%)</span>
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                            {m.verificationStatus !== 'user_confirmed' && (
                                <button className="btn btn-secondary" aria-label="Confirm memory" onClick={() => confirmMemoryApi(m.id).then(loadMemories)}>
                                    <Check size={12} />
                                </button>
                            )}
                            <button className="btn btn-secondary" aria-label="Delete memory" onClick={() => deleteMemoryApi(m.id).then(loadMemories)}>
                                <Trash2 size={12} />
                            </button>
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}
