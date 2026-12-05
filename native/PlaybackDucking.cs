using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;

namespace VoiceScribe.Native
{
    // Keep Core Audio calls off the keyboard hook thread. If the hotkey helper is
    // terminated, Windows closes its pipe and the worker still restores the mixer.
    internal sealed class PlaybackWorker : IDisposable
    {
        private Process child;

        internal void Send(Dictionary<string, object> command, Action<Dictionary<string, object>> reply)
        {
            if (child == null || child.HasExited)
            {
                Dispose();
                if ((string)command["command"] == "restoreAudio")
                {
                    reply(new Dictionary<string, object> { { "id", command["id"] }, { "ok", true } });
                    return;
                }
                ProcessStartInfo start = new ProcessStartInfo(typeof(PlaybackWorker).Assembly.Location, "--playback-worker");
                start.UseShellExecute = false;
                start.CreateNoWindow = true;
                start.RedirectStandardInput = true;
                start.RedirectStandardOutput = true;
                child = Process.Start(start);
                child.OutputDataReceived += delegate(object sender, DataReceivedEventArgs args)
                {
                    if (args.Data != null)
                        reply(new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(args.Data));
                };
                child.BeginOutputReadLine();
            }
            child.StandardInput.WriteLine(new JavaScriptSerializer().Serialize(command));
        }

        public void Dispose()
        {
            if (child == null) return;
            try { child.StandardInput.Close(); } catch (IOException) { }
            child.Dispose();
            child = null;
        }

        internal static int Run()
        {
            BlockingCollection<string> requests = new BlockingCollection<string>();
            Thread reader = new Thread(delegate()
            {
                try
                {
                    string line;
                    while ((line = Console.ReadLine()) != null) requests.Add(line);
                }
                catch (IOException) { }
                finally { requests.CompleteAdding(); }
            });
            reader.IsBackground = true;
            reader.Start();
            PlaybackDucking audio = new PlaybackDucking();
            JavaScriptSerializer json = new JavaScriptSerializer();
            try
            {
                while (!requests.IsCompleted)
                {
                    string line;
                    if (!requests.TryTake(out line, audio.Active ? 250 : Timeout.Infinite))
                    {
                        if (!requests.IsCompleted) audio.Refresh();
                        continue;
                    }
                    Dictionary<string, object> command = json.Deserialize<Dictionary<string, object>>(line);
                    bool ok = true;
                    if ((string)command["command"] == "duckAudio")
                    {
                        object pid;
                        command.TryGetValue("ownerPid", out pid);
                        ok = audio.Start(pid is int ? (int)pid : 0);
                    }
                    else audio.Restore();
                    Dictionary<string, object> result = new Dictionary<string, object> { { "id", command["id"] }, { "ok", ok } };
                    if (!ok) result["error"] = "playback-audio-unavailable";
                    Console.WriteLine(json.Serialize(result));
                    Console.Out.Flush();
                }
            }
            catch (IOException) { } // The parent may have already closed both pipes.
            finally { audio.Restore(); }
            return 0;
        }
    }

    internal sealed class PlaybackDucking
    {
        private const float Factor = 0.1f;
        private static readonly Guid ManagerId = typeof(IAudioSessionManager2).GUID;
        private readonly Dictionary<string, SavedSession> sessions = new Dictionary<string, SavedSession>();
        private readonly HashSet<string> skipped = new HashSet<string>();
        private int ownerPid;
        private string ownerExecutable;
        internal bool Active { get; private set; }

        private sealed class SavedSession
        {
            internal ISimpleAudioVolume Volume;
            internal float Original, Applied;
        }

        internal bool Start(int pid)
        {
            if (!Active)
            {
                ownerPid = pid;
                ownerExecutable = Executable(pid);
                Active = true;
            }
            return Refresh();
        }

        private static string Executable(int pid)
        {
            if (pid <= 0) return null;
            try { using (Process process = Process.GetProcessById(pid)) return process.MainModule.FileName; }
            catch (ArgumentException) { return null; }
            catch (InvalidOperationException) { return null; }
            catch (Win32Exception) { return null; }
        }

        internal bool Refresh()
        {
            IMMDeviceEnumerator enumerator = null;
            IMMDeviceCollection devices = null;
            try
            {
                enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
                enumerator.EnumAudioEndpoints(0, 1, out devices); // eRender, DEVICE_STATE_ACTIVE
                uint count;
                devices.GetCount(out count);
                for (uint index = 0; index < count; index++)
                {
                    IMMDevice device = null;
                    try
                    {
                        devices.Item(index, out device);
                        VisitDevice(device);
                    }
                    catch (COMException) { } // An endpoint can disappear mid-enumeration.
                    finally { Release(device); }
                }
                return true;
            }
            catch (COMException) { return false; }
            finally { Release(devices); Release(enumerator); }
        }

        private void VisitDevice(IMMDevice device)
        {
            IAudioSessionManager2 manager = null;
            IAudioSessionEnumerator list = null;
            try
            {
                Guid iid = ManagerId;
                device.Activate(ref iid, 23, IntPtr.Zero, out manager); // CLSCTX_ALL
                manager.GetSessionEnumerator(out list);
                int count;
                list.GetCount(out count);
                for (int i = 0; i < count; i++)
                {
                    object control = null;
                    try
                    {
                        list.GetSession(i, out control);
                        // Transfer this COM reference to the saved session until restoration.
                        if (Duck(control)) control = null;
                    }
                    catch (COMException) { } // Sessions can expire as clients close.
                    finally { Release(control); }
                }
            }
            finally { Release(list); Release(manager); }
        }

        private bool Duck(object control)
        {
            IAudioSessionControl2 session = control as IAudioSessionControl2;
            ISimpleAudioVolume volume = control as ISimpleAudioVolume;
            if (volume == null || session == null) return false;
            string key;
            session.GetSessionInstanceIdentifier(out key);
            if (sessions.ContainsKey(key) || skipped.Contains(key)) return false;
            int pid;
            session.GetProcessId(out pid);
            // Electron's audio service uses the same executable as the main process.
            if (ownerPid > 0 && (pid == ownerPid || (ownerExecutable != null &&
                String.Equals(Executable(pid), ownerExecutable, StringComparison.OrdinalIgnoreCase))))
            {
                skipped.Add(key);
                return false;
            }
            float original;
            volume.GetMasterVolume(out original);
            if (original == 0f)
            {
                skipped.Add(key);
                return false;
            }
            float applied = original * Factor;
            volume.SetMasterVolume(applied, IntPtr.Zero);
            sessions.Add(key, new SavedSession { Volume = volume, Original = original, Applied = applied });
            return true;
        }

        internal void Restore()
        {
            Active = false;
            foreach (SavedSession saved in sessions.Values)
            {
                try
                {
                    float current;
                    saved.Volume.GetMasterVolume(out current);
                    // A change made in the Windows mixer during dictation takes precedence.
                    if (Math.Abs(current - saved.Applied) < 0.000001f)
                        saved.Volume.SetMasterVolume(saved.Original, IntPtr.Zero);
                }
                catch (COMException) { }
                finally { Release(saved.Volume); }
            }
            sessions.Clear();
            skipped.Clear();
        }

        private static void Release(object value)
        {
            if (value != null) Marshal.ReleaseComObject(value);
        }
    }

    // Core Audio interfaces, in Windows SDK vtable order. Only called methods
    // have full signatures; the unused entries retain their original slots.
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    internal class MMDeviceEnumerator { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDeviceEnumerator
    {
        void EnumAudioEndpoints(int flow, uint mask, out IMMDeviceCollection devices);
    }

    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDeviceCollection
    {
        void GetCount(out uint count);
        void Item(uint index, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDevice
    {
        void Activate(ref Guid iid, uint context, IntPtr activationParams, out IAudioSessionManager2 manager);
    }

    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionManager2
    {
        void GetAudioSessionControl();
        void GetSimpleAudioVolume();
        void GetSessionEnumerator(out IAudioSessionEnumerator sessions);
    }

    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionEnumerator
    {
        void GetCount(out int count);
        void GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
    }

    [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionControl2
    {
        void GetState();
        void GetDisplayName();
        void SetDisplayName();
        void GetIconPath();
        void SetIconPath();
        void GetGroupingParam();
        void SetGroupingParam();
        void RegisterAudioSessionNotification();
        void UnregisterAudioSessionNotification();
        void GetSessionIdentifier();
        void GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
        void GetProcessId(out int pid);
    }

    [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ISimpleAudioVolume
    {
        void SetMasterVolume(float level, IntPtr context);
        void GetMasterVolume(out float level);
    }
}
