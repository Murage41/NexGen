import { useState, useEffect } from 'react';
import { getAuthEmployees, login as apiLogin, stationLogoUrl } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { Fuel } from 'lucide-react';

export default function Login() {
  const { setSession } = useAuth();
  const [employees, setEmployees] = useState<any[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [pin, setPin] = useState('');
  const [logoFailed, setLogoFailed] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    getAuthEmployees()
      .then(res => setEmployees(res.data.data))
      .catch(() => setError('Cannot connect to server'))
      .finally(() => setLoading(false));
  }, []);

  function storeSession(data: any, token?: string, expiresAt?: string) {
    if (!token || !expiresAt) {
      setError('Login response did not include a valid session. Please update the server and try again.');
      return;
    }
    setSession(data, token, expiresAt);
  }

  async function handleLogin() {
    if (!selectedId || pin.length !== 4) return;
    setError('');
    try {
      const res = await apiLogin(selectedId, pin);
      storeSession(res.data.data, res.data.token, res.data.session?.expires_at);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Login failed');
    }
  }

  function handlePinPress(digit: string) {
    if (pin.length < 4) {
      const newPin = pin + digit;
      setPin(newPin);
      if (newPin.length === 4 && selectedId) {
        // Auto-submit on 4th digit
        setTimeout(() => {
          setError('');
          apiLogin(selectedId, newPin)
            .then(res => storeSession(res.data.data, res.data.token, res.data.session?.expires_at))
            .catch((err: any) => {
              setError(err.response?.data?.error || 'Login failed');
              setPin('');
            });
        }, 100);
      }
    }
  }

  function handleBackspace() {
    setPin(pin.slice(0, -1));
    setError('');
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-blue-900 to-blue-700 flex flex-col items-center justify-center px-6">
      {/* The station's logo (M8), on white so its colours show; the name if it cannot load. */}
      {logoFailed ? (
        <div className="text-center mb-8">
          <Fuel size={48} className="text-blue-300 mx-auto mb-2" />
          <h1 className="text-3xl font-bold text-white">NexGen</h1>
          <p className="text-blue-200 text-sm">Petrol Station Manager</p>
        </div>
      ) : (
        // A fixed box, so the sign-in form never jumps when the logo arrives.
        <div className="mb-6 flex h-[136px] w-full max-w-sm items-center justify-center rounded-2xl bg-white px-5 py-4 shadow-xl">
          <img src={stationLogoUrl()} alt="NexGen" className="h-full w-full object-contain" onError={() => setLogoFailed(true)} />
        </div>
      )}

      <div className="bg-white rounded-2xl p-6 w-full max-w-sm shadow-xl">
        {loading ? (
          <p className="text-center text-gray-500">Connecting...</p>
        ) : (
          <>
            {/* Employee Selection */}
            <label className="block text-sm font-medium text-gray-600 mb-2">Select your name</label>
            <div className="grid grid-cols-2 gap-2 mb-6">
              {employees.map(emp => (
                <button
                  key={emp.id}
                  onClick={() => { setSelectedId(emp.id); setPin(''); setError(''); }}
                  className={`p-3 rounded-lg text-sm font-medium border-2 transition ${
                    selectedId === emp.id
                      ? 'border-blue-600 bg-blue-50 text-blue-700'
                      : 'border-gray-200 text-gray-700 hover:border-gray-300'
                  }`}
                >
                  {emp.name}
                  {emp.role && <span className="block text-xs text-gray-400 mt-0.5">{emp.role}</span>}
                </button>
              ))}
              {employees.length === 0 && (
                <p className="col-span-2 text-center text-gray-400 text-sm py-4">
                  No employees found. Add them from the desktop app first.
                </p>
              )}
            </div>

            {selectedId && (
              <>
                {/* PIN Display */}
                <label className="block text-sm font-medium text-gray-600 mb-2 text-center">Enter PIN</label>
                <div className="flex justify-center gap-3 mb-4">
                  {[0, 1, 2, 3].map(i => (
                    <div
                      key={i}
                      className={`w-12 h-12 rounded-lg border-2 flex items-center justify-center text-xl font-bold ${
                        pin.length > i ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-gray-200'
                      }`}
                    >
                      {pin.length > i ? '●' : ''}
                    </div>
                  ))}
                </div>

                {error && <p className="text-red-500 text-sm text-center mb-3">{error}</p>}

                {/* Number Pad */}
                <div className="grid grid-cols-3 gap-2">
                  {['1','2','3','4','5','6','7','8','9','','0','⌫'].map(key => (
                    <button
                      key={key}
                      onClick={() => key === '⌫' ? handleBackspace() : key ? handlePinPress(key) : null}
                      disabled={!key}
                      className={`h-14 rounded-lg text-xl font-medium transition ${
                        key === '⌫'
                          ? 'bg-gray-100 text-gray-600 active:bg-gray-200'
                          : key
                            ? 'bg-gray-50 text-gray-800 active:bg-blue-100'
                            : ''
                      }`}
                    >
                      {key}
                    </button>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
