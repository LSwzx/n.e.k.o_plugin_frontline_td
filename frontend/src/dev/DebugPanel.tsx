// Flow debug telemetry panel (dev only, topLeft below ToastStack):
// tick, speed, tick rate, entity count, top systems by avg time,
// last worker error, and pause / speed step controls.
import { useTranslation } from 'react-i18next';
import { useIntentRouter } from '../client/intent';
import { useRuntimeStore } from '../client/runtime-store';
import { useUiStore } from '../client/ui-store';
import { localName } from '../content/index';
import { SPEED_STEPS } from '../protocol/index';
import { ActionButton, TacticalPanel } from '../ui/kit/index';
import styles from './DebugPanel.module.css';

const COST_TOGGLES = [
  ['n8ao', 'dev.fx_n8ao'],
  ['bloom', 'dev.fx_bloom'],
  ['smaa', 'dev.fx_smaa'],
  ['shadows', 'dev.fx_shadows'],
  ['scatter', 'dev.fx_scatter'],
] as const;

export function DebugPanel({
  sceneLayerIds,
}: {
  // Assembled SCENE_LAYERS ids, passed in by app so dev/ stays
  // feature-free.
  sceneLayerIds: readonly string[];
}) {
  const { t } = useTranslation();
  const router = useIntentRouter();
  const stats = useRuntimeStore((state) => state.stats);
  const error = useRuntimeStore((state) => state.error);
  const grassDensity = useUiStore((state) => state.grassDensity);
  const setGrassDensity = useUiStore((state) => state.setGrassDensity);
  const info2d = useUiStore((state) => state.info2d);
  const setInfo2d = useUiStore((state) => state.setInfo2d);
  const renderCost = useUiStore((state) => state.renderCost);
  const setRenderCost = useUiStore((state) => state.setRenderCost);
  const renderStats = useUiStore((state) => state.renderStats);
  const gpuStats = useUiStore((state) => state.gpuStats);
  const gpuPerObject = useUiStore((state) => state.gpuPerObject);
  const setGpuPerObject = useUiStore((state) => state.setGpuPerObject);
  const hiddenSceneLayers = useUiStore((state) => state.hiddenSceneLayers);
  const setSceneLayerHidden = useUiStore((state) => state.setSceneLayerHidden);

  const systems = (stats?.systems ?? [])
    .slice()
    .sort((a, b) => b.avgMs - a.avgMs)
    .slice(0, 10);

  const isPaused = stats === null || stats.paused;
  const speedText = isPaused
    ? t('dev.paused')
    : t('dev.speed_value', { n: SPEED_STEPS[stats.speedIndex] ?? 0 });

  return (
    <TacticalPanel
      tone="neutral"
      compact
      title={t('dev.title')}
      badge={speedText}
      className={styles['panel']}
      bodyClassName={styles['body']}
    >
      <div className={styles['metrics']}>
        <div className={styles['row']}>
          <span className={styles['label']}>{t('dev.tick')}</span>
          <span className={styles['value']}>{stats?.tick ?? 0}</span>
        </div>
        <div className={styles['row']}>
          <span className={styles['label']}>{t('dev.speed')}</span>
          <span className={styles['value']}>{speedText}</span>
        </div>
        <div className={styles['row']}>
          <span className={styles['label']}>{t('dev.tick_rate')}</span>
          <span className={styles['value']}>{(stats?.tickRate ?? 0).toFixed(1)}</span>
        </div>
        <div className={styles['row']}>
          <span className={styles['label']}>{t('dev.entities')}</span>
          <span className={styles['value']}>{stats?.entityCount ?? 0}</span>
        </div>
        <div className={styles['row']}>
          <span className={styles['label']}>{t('dev.fps')}</span>
          <span className={styles['value']}>{renderStats?.fps ?? 0}</span>
        </div>
        <div className={styles['row']}>
          <span className={styles['label']}>{t('dev.frame_ms')}</span>
          <span className={styles['value']}>{(renderStats?.frameMs ?? 0).toFixed(2)}</span>
        </div>
        <div className={styles['row']}>
          <span className={styles['label']}>{t('dev.draw_calls')}</span>
          <span className={styles['value']}>{renderStats?.drawCalls ?? 0}</span>
        </div>
        <div className={styles['row']}>
          <span className={styles['label']}>{t('dev.triangles')}</span>
          <span className={styles['value']}>{renderStats?.triangles ?? 0}</span>
        </div>
        <div className={styles['row']}>
          <span className={styles['label']}>{t('dev.lines')}</span>
          <span className={styles['value']}>{renderStats?.lines ?? 0}</span>
        </div>
        <div className={styles['row']}>
          <span className={styles['label']}>{t('dev.points')}</span>
          <span className={styles['value']}>{renderStats?.points ?? 0}</span>
        </div>
        <div className={styles['row']}>
          <span className={styles['label']}>{t('dev.programs')}</span>
          <span className={styles['value']}>{renderStats?.programs ?? 0}</span>
        </div>
        <div className={styles['row']}>
          <span className={styles['label']}>{t('dev.geometries')}</span>
          <span className={styles['value']}>{renderStats?.geometries ?? 0}</span>
        </div>
        <div className={styles['row']}>
          <span className={styles['label']}>{t('dev.textures')}</span>
          <span className={styles['value']}>{renderStats?.textures ?? 0}</span>
        </div>
      </div>

      <div className={styles['section']}>
        <div className={styles['sectionTitle']}>{t('dev.gpu')}</div>
        {gpuStats !== null && (
          <>
            <div className={styles['row']}>
              <span className={styles['label']}>{t('dev.renderer')}</span>
              <span className={styles['value']}>{gpuStats.renderer}</span>
            </div>
            <div className={styles['row']}>
              <span className={styles['label']}>{t('dev.buffer')}</span>
              <span className={styles['value']}>
                {gpuStats.bufferWidth}×{gpuStats.bufferHeight}
              </span>
            </div>
            <div className={styles['row']}>
              <span className={styles['label']}>{t('dev.dpr')}</span>
              <span className={styles['value']}>{gpuStats.dpr}</span>
            </div>
          </>
        )}
        {gpuStats === null || !gpuStats.available ? (
          <div className={styles['empty']}>{t('dev.gpu_unavailable')}</div>
        ) : (
          <>
            {gpuStats.labels
              .filter((l) => !l.label.includes('/'))
              .sort((a, b) => b.ms - a.ms)
              .map((l) => (
                <div
                  key={l.label}
                  className={styles['row']}
                  data-gpu-label={l.label}
                  data-gpu-ms={l.ms.toFixed(2)}
                >
                  <span className={styles['label']}>{l.label}</span>
                  <span className={styles['value']}>{l.ms.toFixed(2)}</span>
                </div>
              ))}
            <div
              className={styles['row']}
              data-gpu-label="total"
              data-gpu-ms={gpuStats.totalMs.toFixed(2)}
            >
              <span className={styles['label']}>{t('dev.gpu_total')}</span>
              <span className={styles['value']}>{gpuStats.totalMs.toFixed(2)}</span>
            </div>
          </>
        )}
      </div>

      <div className={styles['section']}>
        <div className={styles['sectionHeader']}>
          <span className={styles['sectionTitle']}>{t('dev.scene_breakdown')}</span>
          <label className={styles['toggleLabel']}>
            <span>{t('dev.scene_breakdown_toggle')}</span>
            <input
              type="checkbox"
              data-gpu-per-object
              checked={gpuPerObject}
              onChange={(e) => {
                setGpuPerObject(e.target.checked);
              }}
            />
          </label>
        </div>
        {gpuPerObject && gpuStats !== null && gpuStats.available && (
          <>
            {gpuStats.labels
              .filter((l) => l.label.includes('/'))
              .sort((a, b) => b.ms - a.ms)
              .slice(0, 15)
              .map((l) => (
                <div
                  key={l.label}
                  className={styles['row']}
                  data-scene-label={l.label}
                  data-scene-ms={l.ms.toFixed(2)}
                  data-scene-calls={l.calls.toFixed(1)}
                >
                  <span className={styles['label']}>{l.label}</span>
                  <span className={styles['value']}>
                    {l.ms.toFixed(2)} ×{l.calls.toFixed(0)}
                  </span>
                </div>
              ))}
          </>
        )}
      </div>

      <div className={styles['section']}>
        <div className={styles['sectionTitle']}>{t('dev.scene_layers')}</div>
        {sceneLayerIds.map((id) => (
          <div key={id} className={styles['row']}>
            <span className={styles['label']}>{id}</span>
            <input
              type="checkbox"
              data-scene-layer={id}
              checked={!hiddenSceneLayers.has(id)}
              onChange={(e) => {
                setSceneLayerHidden(id, !e.target.checked);
              }}
            />
          </div>
        ))}
      </div>

      <div className={styles['section']}>
        <div className={styles['sectionTitle']}>{t('dev.render_cost')}</div>
        {COST_TOGGLES.map(([key, label]) => (
          <div key={key} className={styles['row']}>
            <span className={styles['label']}>{t(label)}</span>
            <input
              type="checkbox"
              data-cost={key}
              checked={renderCost[key]}
              onChange={(e) => {
                setRenderCost({ [key]: e.target.checked });
              }}
            />
          </div>
        ))}
        <div className={styles['row']}>
          <span className={styles['label']}>{t('dev.dpr_cap')}</span>
          <select
            value={renderCost.dprCap}
            onChange={(e) => {
              setRenderCost({ dprCap: Number(e.target.value) });
            }}
          >
            <option value={0}>{t('dev.dpr_native')}</option>
            <option value={1.5}>1.5</option>
            <option value={1}>1.0</option>
          </select>
        </div>
      </div>

      <div className={styles['section']}>
        <div className={styles['sectionTitle']}>{t('dev.systems')}</div>
        {systems.length === 0 ? (
          <div className={styles['empty']}>{t('dev.systems_empty')}</div>
        ) : (
          systems.map((system) => (
            <div key={system.id} className={styles['row']}>
              <span className={styles['systemName']}>{localName(system.id)}</span>
              <span className={styles['value']}>{system.avgMs.toFixed(3)}</span>
            </div>
          ))
        )}
      </div>

      {error !== null && (
        <div className={styles['error']}>
          {t('dev.error')}
          {error}
        </div>
      )}

      <div className={styles['row']}>
        <span className={styles['label']}>{t('dev.grass_density')}</span>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(grassDensity * 100)}
          onChange={(e) => {
            setGrassDensity(Number(e.target.value) / 100);
          }}
        />
      </div>

      <div className={styles['row']}>
        <span className={styles['label']}>{t('dev.info2d')}</span>
        <input
          type="checkbox"
          checked={info2d}
          onChange={(e) => {
            setInfo2d(e.target.checked);
          }}
        />
      </div>

      <div className={styles['controls']}>
        <ActionButton
          size="sm"
          variant={stats?.paused === true ? 'active' : 'default'}
          onClick={() => {
            router.dispatch({ kind: 'runtime.toggle_pause' });
          }}
        >
          {stats?.paused === true ? t('dev.resume') : t('dev.pause')}
        </ActionButton>
        {([1, 2, 3] as const).map((index) => (
          <ActionButton
            key={index}
            size="sm"
            variant={
              stats !== null && !stats.paused && stats.speedIndex === index ? 'active' : 'default'
            }
            onClick={() => {
              router.dispatch({ kind: 'runtime.set_speed', index });
            }}
          >
            {t('dev.speed_value', { n: index })}
          </ActionButton>
        ))}
      </div>
    </TacticalPanel>
  );
}
