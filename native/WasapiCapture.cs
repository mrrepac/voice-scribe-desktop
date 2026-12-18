using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

namespace VoiceScribe.Native
{
    // Only the keyboard hook can create a capture. IPC may renew or shorten it, never open one.
    internal sealed class WasapiCapture
    {
        internal readonly string Id = Guid.NewGuid().ToString("N");
        private readonly Stopwatch time = Stopwatch.StartNew();
        private readonly Action<Dictionary<string, object>> emit;
        private volatile bool cancelled;
        private volatile int deadline = Int32.MaxValue;
        private volatile int lease = 5000;
        internal volatile bool Done;
        internal WasapiCapture(Action<Dictionary<string, object>> output) { emit = output; }
        internal void Start()
        {
            Thread thread = new Thread(Run) { IsBackground = true, Name = "Voice Scribe WASAPI" };
            thread.SetApartmentState(ApartmentState.MTA);
            thread.Start();
        }
        internal void Renew() { lease = (int)time.ElapsedMilliseconds + 5000; }
        internal void Cancel() { cancelled = true; }
        internal void Finish()
        {
            if (deadline == Int32.MaxValue) deadline = (int)time.ElapsedMilliseconds + 250;
        }
        private bool Live()
        {
            if (cancelled || time.ElapsedMilliseconds >= deadline) return false;
            if (time.ElapsedMilliseconds >= lease) throw new TimeoutException();
            return true;
        }
        private Dictionary<string,object> Packet(string action)
        {
            return new Dictionary<string,object> { {"event","hotkey"}, {"action",action}, {"capture",Id} };
        }
        private static void Release(object obj)
        {
            if (obj != null) Marshal.ReleaseComObject(obj);
        }
        private void Run()
        {
            string failure = null;
            try { Record(); }
            catch (Exception e) { failure = e.GetType().Name + " 0x" + e.HResult.ToString("X8"); }
            finally
            {
                Done = true;
                var end = Packet("wasapi-end");
                end["error"] = failure;
                end["cancelled"] = cancelled;
                end["elapsedMs"] = time.ElapsedMilliseconds;
                emit(end);
            }
        }
        private void Record()
        {
            CaptureEnumerator devices = null;
            CaptureDevice device = null;
            AudioClient client = null;
            CaptureClient input = null;
            bool started = false;
            try
            {
                if (!Live()) return;
                devices = (CaptureEnumerator)new MMDeviceEnumerator();
                devices.GetDefaultAudioEndpoint(1, 0, out device); // capture, console
                Guid iid = typeof(AudioClient).GUID;
                device.Activate(ref iid, 23, IntPtr.Zero, out client);
                long opened = time.ElapsedMilliseconds;
                if (!Live()) return;
                var format = new WaveFormat { tag=1, channels=1, rate=16000, bytesPerSecond=32000, align=2, bits=16 };
                // Shared mode with the Windows audio engine doing rate and channel conversion.
                client.Initialize(0, 0x80000000u, 1000000, 0, ref format, IntPtr.Zero);
                iid = typeof(CaptureClient).GUID;
                client.GetService(ref iid, out input);
                if (!Live()) return;
                client.Start();
                started = true;
                long startedMs = time.ElapsedMilliseconds;
                long first = -1, lastPacket = startedMs;
                byte[] block = new byte[3200];
                int used = 0;
                while (Live())
                {
                    uint size;
                    input.GetNextPacketSize(out size);
                    if (size == 0)
                    {
                        if (time.ElapsedMilliseconds - lastPacket > 3000) throw new TimeoutException();
                        Thread.Sleep(4);
                        continue;
                    }
                    IntPtr data;
                    uint frames, flags;
                    input.GetBuffer(out data, out frames, out flags, IntPtr.Zero, IntPtr.Zero);
                    try
                    {
                        if (frames > 0) lastPacket = time.ElapsedMilliseconds;
                        if (frames > 0 && first < 0) first = lastPacket;
                        int bytes = checked((int)frames * 2);
                        for (int offset=0; offset<bytes;)
                        {
                            int count = Math.Min(block.Length-used, bytes-offset);
                            if ((flags & 2) != 0) Array.Clear(block,used,count);
                            else Marshal.Copy(IntPtr.Add(data,offset), block, used, count);
                            offset += count;
                            used += count;
                            if (used == block.Length) { Send(block,used); used=0; }
                        }
                    }
                    finally { input.ReleaseBuffer(frames); }
                    if (first >= 0 && opened >= 0)
                    {
                        var ready = Packet("wasapi-ready");
                        ready["openMs"]=opened; ready["startMs"]=startedMs; ready["firstMs"]=first;
                        emit(ready);
                        opened = -1;
                    }
                }
                if (!cancelled && used > 0) Send(block,used);
            }
            finally
            {
                try { if (started) client.Stop(); }
                finally { Release(input); Release(client); Release(device); Release(devices); }
            }
        }
        private void Send(byte[] block,int count)
        {
            var packet = Packet("wasapi-pcm");
            packet["pcm"] = Convert.ToBase64String(block,0,count);
            emit(packet);
        }
    }

    [StructLayout(LayoutKind.Sequential, Pack=2)]
    internal struct WaveFormat
    {
        internal ushort tag, channels;
        internal uint rate, bytesPerSecond;
        internal ushort align, bits, extra;
    }
    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface CaptureEnumerator
    {
        void EnumAudioEndpoints(int flow, uint mask, out IntPtr devices);
        void GetDefaultAudioEndpoint(int flow,int role,out CaptureDevice device);
    }
    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface CaptureDevice
    {
        void Activate(ref Guid iid,uint context,IntPtr args,out AudioClient client);
    }
    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface AudioClient
    {
        void Initialize(int mode,uint flags,long duration,long period,ref WaveFormat format,IntPtr session);
        void GetBufferSize(out uint size);
        void GetStreamLatency(out long latency);
        void GetCurrentPadding(out uint padding);
        void IsFormatSupported(int mode,IntPtr format,IntPtr closest);
        void GetMixFormat(out IntPtr format);
        void GetDevicePeriod(out long normal,out long minimum);
        void Start();
        void Stop();
        void Reset();
        void SetEventHandle(IntPtr handle);
        void GetService(ref Guid iid,out CaptureClient capture);
    }
    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface CaptureClient
    {
        void GetBuffer(out IntPtr data,out uint frames,out uint flags,IntPtr position,IntPtr timestamp);
        void ReleaseBuffer(uint frames);
        void GetNextPacketSize(out uint frames);
    }
}
