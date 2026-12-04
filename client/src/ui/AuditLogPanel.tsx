import { useEffect, useMemo, useState } from 'react';
import {
  AUDIT_RECORDS_CHANGED_EVENT,
  clearAuditRecords,
  filterAuditRecords,
  getAuditRecords,
  serializeAuditCsv,
  serializeAuditJson,
  type AuditRecord
} from '../reconstruct';

function downloadAuditFile(
  format: 'csv' | 'json',
  records: readonly AuditRecord[]
): void {
  const content =
    format === 'json' ? serializeAuditJson(records) : serializeAuditCsv(records);
  const blob = new Blob([content], {
    type: format === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8'
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `datashadow-audit.${format}`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function displayList(values: readonly string[]): string {
  return values.length > 0 ? values.join(', ') : 'None';
}

export function AuditLogPanel() {
  const [records, setRecords] = useState<readonly AuditRecord[]>([]);
  const [filter, setFilter] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const refresh = async (): Promise<void> => {
      try {
        const nextRecords = await getAuditRecords();
        if (active) {
          setRecords(nextRecords);
          setErrorMessage(null);
        }
      } catch {
        if (active) {
          setErrorMessage('Encrypted audit history could not be read.');
        }
      }
    };
    const onChanged = (): void => void refresh();

    void refresh();
    window.addEventListener(AUDIT_RECORDS_CHANGED_EVENT, onChanged);
    return () => {
      active = false;
      window.removeEventListener(AUDIT_RECORDS_CHANGED_EVENT, onChanged);
    };
  }, []);

  const filteredRecords = useMemo(
    () => filterAuditRecords(records, filter),
    [records, filter]
  );

  async function clearHistory(): Promise<void> {
    try {
      await clearAuditRecords();
      setConfirmClear(false);
      setErrorMessage(null);
    } catch {
      setErrorMessage('Audit history could not be cleared.');
    }
  }

  function exportFile(format: 'csv' | 'json'): void {
    try {
      downloadAuditFile(format, filteredRecords);
      setErrorMessage(null);
    } catch {
      setErrorMessage('Audit export could not be created.');
    }
  }

  return (
    <section className="flow-panel audit-panel" aria-labelledby="audit-title">
      <div className="audit-heading">
        <div>
          <span className="section-kicker">LOCAL · ENCRYPTED</span>
          <h2 id="audit-title">Audit history</h2>
          <p>Records contain request metadata only; payload values are never stored.</p>
        </div>
        <span className="audit-count">{records.length} records</span>
      </div>

      <div className="audit-controls">
        <label className="audit-filter">
          <span>Filter audit records</span>
          <input
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
            placeholder="Feature, route, reason or field"
          />
        </label>
        <div className="audit-actions">
          <button
            className="secondary-button"
            type="button"
            disabled={filteredRecords.length === 0}
            onClick={() => exportFile('json')}
          >
            Export JSON
          </button>
          <button
            className="secondary-button"
            type="button"
            disabled={filteredRecords.length === 0}
            onClick={() => exportFile('csv')}
          >
            Export CSV
          </button>
          <button
            className="danger-button"
            type="button"
            disabled={records.length === 0}
            onClick={() => setConfirmClear(true)}
          >
            Clear audit history
          </button>
        </div>
      </div>

      {errorMessage && (
        <p className="error-message" role="alert">
          {errorMessage}
        </p>
      )}

      {confirmClear && (
        <div
          className="audit-confirm"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="audit-clear-title"
          aria-describedby="audit-clear-description"
          onKeyDown={(event) => {
            if (event.key === 'Escape') setConfirmClear(false);
          }}
        >
          <div>
            <h3 id="audit-clear-title">Clear audit history?</h3>
            <p id="audit-clear-description">
              Only audit records will be removed. Encrypted profiles and queued requests
              will remain on this device.
            </p>
          </div>
          <div className="audit-actions">
            <button
              className="secondary-button"
              type="button"
              autoFocus
              onClick={() => setConfirmClear(false)}
            >
              Cancel
            </button>
            <button
              className="danger-button"
              type="button"
              onClick={() => void clearHistory()}
            >
              Clear history
            </button>
          </div>
        </div>
      )}

      {filteredRecords.length === 0 ? (
        <p className="audit-empty">
          {records.length === 0
            ? 'No request records yet. Guarded requests will appear here.'
            : 'No audit records match this filter.'}
        </p>
      ) : (
        <div
          className="audit-table-wrap"
          role="region"
          aria-label="Audit records"
          tabIndex={0}
        >
          <table className="audit-table">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Feature</th>
                <th scope="col">Route</th>
                <th scope="col">Reason</th>
                <th scope="col">Collected</th>
                <th scope="col">Sent</th>
                <th scope="col">Transforms</th>
                <th scope="col">Bytes</th>
              </tr>
            </thead>
            <tbody>
              {filteredRecords.map((record, index) => (
                <tr key={`${record.timestamp}-${record.feature}-${index}`}>
                  <td>{new Date(record.timestamp).toLocaleString()}</td>
                  <td>{record.feature}</td>
                  <td>
                    <span className={`route-chip route-${record.route.toLowerCase()}`}>
                      {record.route}
                    </span>
                  </td>
                  <td>{record.reason}</td>
                  <td>{displayList(record.fieldsCollected)}</td>
                  <td>{displayList(record.fieldsSent)}</td>
                  <td>{displayList(record.transforms)}</td>
                  <td>
                    {record.bytesSent} sent / {record.bytesTraditional} traditional
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
