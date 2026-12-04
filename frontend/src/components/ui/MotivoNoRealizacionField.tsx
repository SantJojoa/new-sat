interface MotivoNoRealizacionFieldProps {
    value: string;
    onChange: (value: string) => void;
}

export default function MotivoNoRealizacionField({ value, onChange }: MotivoNoRealizacionFieldProps) {
    return (
        <div>
            <label className="block text-xs font-semibold text-zinc-500 uppercase tracking-wider mb-1">
                ¿Por qué no se realizó? <span className="text-red-500">*</span>
            </label>
            <textarea
                value={value}
                onChange={e => onChange(e.target.value)}
                rows={3}
                maxLength={2000}
                required
                placeholder="Explique el motivo por el cual no se realizó la actividad..."
                className="w-full px-3 py-2 rounded-lg border border-zinc-300 focus:ring-2 focus:ring-primary focus:border-primary outline-none text-sm resize-none"
            />
            <p className="text-zinc-400 text-xs mt-1 text-right">{value.length}/2000</p>
        </div>
    );
}
