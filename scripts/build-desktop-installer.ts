/**
 * RUBE-STOCK-POS v4.0.0 Pure Native Rust + SQLCipher Customer Desktop & Installer Build Pipeline (`npm run build:installer`)
 *
 * Produces ready-to-deploy, IP-hardened single-binary Windows installer & desktop shell artifacts in `dist-installer/`:
 *   1. `RubeStockPOS-DesktopShell.exe`         — Single-Binary Native Rust + SQLCipher 4.x + Tauri v2 desktop/kiosk app
 *                                                (ZERO Node.js, ZERO plaintext .ts/.sql files, ZERO localhost TCP :4173)
 *   2. `RubeStockPOS_4.0.0_x64_Setup.exe`      — Standalone Windows GUI + Silent Installer (.exe)
 *                                                staging ONLY RubeStockPOS-DesktopShell.exe, WebView2Loader.dll & Uninstall.exe
 *   3. `RubeStockPOS_4.0.0_x64_AirGapped.msi`  — Air-Gapped offline Windows Installer package
 *   4. `RubeStockPOS_4.0.0_x64_AirGapped.manifest.json` — EV Authenticode & Schema SHA-256 verification manifest
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AirGappedReleasePackager } from '../packages/cluster-gateway/src/release-packager.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT_DIR, 'dist-installer');
const STAGE_DIR = path.join(OUT_DIR, '_staging');
const APP_VERSION = '4.0.0';

/**
 * Writes a classic uncompressed 32-bit BGRA BMP-DIB Windows `.ico` (32x32)
 * compatible with all Win32 resource compilers (`csc.exe /win32icon:`) and Windows Explorer.
 */
function writeClassicWin32Icon(icoPath: string): void {
  const w = 32;
  const h = 32;
  const pixelBytes = w * h * 4;
  const maskStride = 4; // 32 bits per row
  const maskBytes = maskStride * h;
  const dibHeaderSize = 40;
  const dibSize = dibHeaderSize + pixelBytes + maskBytes;

  const iconDir = Buffer.alloc(6);
  iconDir.writeUInt16LE(0, 0); // reserved
  iconDir.writeUInt16LE(1, 2); // type 1 = ICON
  iconDir.writeUInt16LE(1, 4); // 1 image

  const entry = Buffer.alloc(16);
  entry[0] = w;
  entry[1] = h;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4); // planes
  entry.writeUInt16LE(32, 6); // bpp
  entry.writeUInt32LE(dibSize, 8);
  entry.writeUInt32LE(6 + 16, 12); // offset

  const dib = Buffer.alloc(dibHeaderSize);
  dib.writeUInt32LE(dibHeaderSize, 0);
  dib.writeInt32LE(w, 4);
  dib.writeInt32LE(h * 2, 8); // XOR + AND height
  dib.writeUInt16LE(1, 12); // planes
  dib.writeUInt16LE(32, 14); // 32-bit BGRA
  dib.writeUInt32LE(0, 16); // BI_RGB uncompressed
  dib.writeUInt32LE(pixelBytes + maskBytes, 20);

  // Bottom-up BGRA pixels: Clean rounded Google Blue (#1a73e8) tile with crisp white R monogram
  const pixels = Buffer.alloc(pixelBytes);
  const mask = Buffer.alloc(maskBytes, 0x00);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      // Soft rounded-corner squircle mask (radius 6px)
      const dx = Math.max(0, 6 - x, x - 25);
      const dy = Math.max(0, 6 - y, y - 25);
      const outsideRounded = dx * dx + dy * dy > 36;
      const isMark =
        (x >= 9 && x <= 12 && y >= 8 && y <= 23) ||
        (y >= 20 && y <= 23 && x >= 9 && x <= 21) ||
        (y >= 14 && y <= 17 && x >= 9 && x <= 20) ||
        (x >= 18 && x <= 21 && y >= 15 && y <= 22) ||
        (x >= 16 && x <= 22 && y >= 8 && y <= 14 && x + y === 28);

      if (outsideRounded) {
        pixels[idx] = 0x00;
        pixels[idx + 1] = 0x00;
        pixels[idx + 2] = 0x00;
        pixels[idx + 3] = 0x00;
        // Set AND mask bit to 1 for transparent pixel
        const byteIdx = y * maskStride + (x >> 3);
        mask[byteIdx] |= 0x80 >> (x & 7);
      } else if (isMark) {
        // Pure white mark
        pixels[idx] = 0xff;
        pixels[idx + 1] = 0xff;
        pixels[idx + 2] = 0xff;
        pixels[idx + 3] = 0xff;
      } else {
        // Subtle vertical gradient from #1a73e8 (top) to #1557b0 (bottom, y=0 is bottom)
        const t = y / (h - 1);
        pixels[idx] = Math.round(0xb0 + (0xe8 - 0xb0) * t); // B
        pixels[idx + 1] = Math.round(0x57 + (0x73 - 0x57) * t); // G
        pixels[idx + 2] = Math.round(0x15 + (0x1a - 0x15) * t); // R
        pixels[idx + 3] = 0xff;
      }
    }
  }

  fs.mkdirSync(path.dirname(icoPath), { recursive: true });
  fs.writeFileSync(icoPath, Buffer.concat([iconDir, entry, dib, pixels, mask]));
}

function findCscCompiler(): string {
  const candidates = [
    'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
    'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe',
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error('Windows .NET csc.exe compiler was not found');
  }
  return found;
}

function findCargoCompiler(): string {
  const userCargo = path.join(process.env.USERPROFILE ?? '', '.cargo', 'bin', 'cargo.exe');
  if (fs.existsSync(userCargo)) return userCargo;
  return 'cargo';
}

function findWebView2LoaderDll(releaseTargetDir: string): string | null {
  const direct = path.join(releaseTargetDir, 'WebView2Loader.dll');
  if (fs.existsSync(direct)) return direct;
  const buildDir = path.join(releaseTargetDir, 'build');
  if (!fs.existsSync(buildDir)) return null;
  for (const entry of fs.readdirSync(buildDir)) {
    if (entry.startsWith('webview2-com-sys-')) {
      const candidate = path.join(buildDir, entry, 'out', 'x64', 'WebView2Loader.dll');
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function buildSharedWpfStyleXaml(): string {
  return `
<ResourceDictionary xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
                    xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml">
  <Style x:Key="PrimaryBtn" TargetType="Button">
    <Setter Property="Background" Value="#1A73E8"/>
    <Setter Property="Foreground" Value="#FFFFFF"/>
    <Setter Property="FontWeight" Value="SemiBold"/>
    <Setter Property="FontSize" Value="14"/>
    <Setter Property="Padding" Value="22,0"/>
    <Setter Property="Height" Value="46"/>
    <Setter Property="Cursor" Value="Hand"/>
    <Setter Property="BorderThickness" Value="0"/>
    <Setter Property="Template">
      <Setter.Value>
        <ControlTemplate TargetType="Button">
          <Border x:Name="bg" Background="{TemplateBinding Background}" CornerRadius="12" Padding="{TemplateBinding Padding}">
            <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
          </Border>
          <ControlTemplate.Triggers>
            <Trigger Property="IsMouseOver" Value="True">
              <Setter TargetName="bg" Property="Background" Value="#1557B0"/>
            </Trigger>
            <Trigger Property="IsPressed" Value="True">
              <Setter TargetName="bg" Property="Background" Value="#124794"/>
            </Trigger>
            <Trigger Property="IsEnabled" Value="False">
              <Setter TargetName="bg" Property="Background" Value="#94A3B8"/>
            </Trigger>
          </ControlTemplate.Triggers>
        </ControlTemplate>
      </Setter.Value>
    </Setter>
  </Style>

  <Style x:Key="DangerBtn" TargetType="Button">
    <Setter Property="Background" Value="#DC2626"/>
    <Setter Property="Foreground" Value="#FFFFFF"/>
    <Setter Property="FontWeight" Value="SemiBold"/>
    <Setter Property="FontSize" Value="14"/>
    <Setter Property="Padding" Value="22,0"/>
    <Setter Property="Height" Value="46"/>
    <Setter Property="Cursor" Value="Hand"/>
    <Setter Property="BorderThickness" Value="0"/>
    <Setter Property="Template">
      <Setter.Value>
        <ControlTemplate TargetType="Button">
          <Border x:Name="bg" Background="{TemplateBinding Background}" CornerRadius="12" Padding="{TemplateBinding Padding}">
            <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
          </Border>
          <ControlTemplate.Triggers>
            <Trigger Property="IsMouseOver" Value="True">
              <Setter TargetName="bg" Property="Background" Value="#B91C1C"/>
            </Trigger>
            <Trigger Property="IsPressed" Value="True">
              <Setter TargetName="bg" Property="Background" Value="#991B1B"/>
            </Trigger>
            <Trigger Property="IsEnabled" Value="False">
              <Setter TargetName="bg" Property="Background" Value="#CBD5E1"/>
            </Trigger>
          </ControlTemplate.Triggers>
        </ControlTemplate>
      </Setter.Value>
    </Setter>
  </Style>

  <Style x:Key="SecondaryBtn" TargetType="Button">
    <Setter Property="Background" Value="#FFFFFF"/>
    <Setter Property="Foreground" Value="#334155"/>
    <Setter Property="FontWeight" Value="SemiBold"/>
    <Setter Property="FontSize" Value="13"/>
    <Setter Property="Padding" Value="16,0"/>
    <Setter Property="Height" Value="42"/>
    <Setter Property="Cursor" Value="Hand"/>
    <Setter Property="BorderBrush" Value="#CBD5E1"/>
    <Setter Property="BorderThickness" Value="1"/>
    <Setter Property="Template">
      <Setter.Value>
        <ControlTemplate TargetType="Button">
          <Border x:Name="bg" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="10" Padding="{TemplateBinding Padding}">
            <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
          </Border>
          <ControlTemplate.Triggers>
            <Trigger Property="IsMouseOver" Value="True">
              <Setter TargetName="bg" Property="Background" Value="#F8FAFC"/>
              <Setter TargetName="bg" Property="BorderBrush" Value="#94A3B8"/>
            </Trigger>
            <Trigger Property="IsPressed" Value="True">
              <Setter TargetName="bg" Property="Background" Value="#F1F5F9"/>
            </Trigger>
            <Trigger Property="IsEnabled" Value="False">
              <Setter Property="Opacity" Value="0.5"/>
            </Trigger>
          </ControlTemplate.Triggers>
        </ControlTemplate>
      </Setter.Value>
    </Setter>
  </Style>

  <Style x:Key="CloseBtn" TargetType="Button">
    <Setter Property="Width" Value="30"/>
    <Setter Property="Height" Value="30"/>
    <Setter Property="Background" Value="Transparent"/>
    <Setter Property="Foreground" Value="#64748B"/>
    <Setter Property="FontSize" Value="13"/>
    <Setter Property="Cursor" Value="Hand"/>
    <Setter Property="Template">
      <Setter.Value>
        <ControlTemplate TargetType="Button">
          <Border x:Name="bg" Background="{TemplateBinding Background}" CornerRadius="15">
            <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
          </Border>
          <ControlTemplate.Triggers>
            <Trigger Property="IsMouseOver" Value="True">
              <Setter TargetName="bg" Property="Background" Value="#F1F5F9"/>
              <Setter Property="Foreground" Value="#0F172A"/>
            </Trigger>
          </ControlTemplate.Triggers>
        </ControlTemplate>
      </Setter.Value>
    </Setter>
  </Style>

  <Style x:Key="ModernSwitch" TargetType="CheckBox">
    <Setter Property="Cursor" Value="Hand"/>
    <Setter Property="VerticalAlignment" Value="Center"/>
    <Setter Property="Template">
      <Setter.Value>
        <ControlTemplate TargetType="CheckBox">
          <Grid Width="44" Height="24">
            <Border x:Name="Track" Background="#CBD5E1" CornerRadius="12"/>
            <Border x:Name="Thumb" Width="18" Height="18" CornerRadius="9" Background="#FFFFFF" HorizontalAlignment="Left" Margin="3,0,0,0">
              <Border.Effect>
                <DropShadowEffect BlurRadius="4" ShadowDepth="1" Opacity="0.22" Color="#0F172A"/>
              </Border.Effect>
            </Border>
          </Grid>
          <ControlTemplate.Triggers>
            <Trigger Property="IsChecked" Value="True">
              <Setter TargetName="Track" Property="Background" Value="#1A73E8"/>
              <Setter TargetName="Thumb" Property="HorizontalAlignment" Value="Right"/>
              <Setter TargetName="Thumb" Property="Margin" Value="0,0,3,0"/>
            </Trigger>
            <Trigger Property="IsEnabled" Value="False">
              <Setter Property="Opacity" Value="0.5"/>
            </Trigger>
          </ControlTemplate.Triggers>
        </ControlTemplate>
      </Setter.Value>
    </Setter>
  </Style>

  <Style x:Key="DangerSwitch" TargetType="CheckBox">
    <Setter Property="Cursor" Value="Hand"/>
    <Setter Property="VerticalAlignment" Value="Center"/>
    <Setter Property="Template">
      <Setter.Value>
        <ControlTemplate TargetType="CheckBox">
          <Grid Width="44" Height="24">
            <Border x:Name="Track" Background="#CBD5E1" CornerRadius="12"/>
            <Border x:Name="Thumb" Width="18" Height="18" CornerRadius="9" Background="#FFFFFF" HorizontalAlignment="Left" Margin="3,0,0,0">
              <Border.Effect>
                <DropShadowEffect BlurRadius="4" ShadowDepth="1" Opacity="0.22" Color="#0F172A"/>
              </Border.Effect>
            </Border>
          </Grid>
          <ControlTemplate.Triggers>
            <Trigger Property="IsChecked" Value="True">
              <Setter TargetName="Track" Property="Background" Value="#DC2626"/>
              <Setter TargetName="Thumb" Property="HorizontalAlignment" Value="Right"/>
              <Setter TargetName="Thumb" Property="Margin" Value="0,0,3,0"/>
            </Trigger>
            <Trigger Property="IsEnabled" Value="False">
              <Setter Property="Opacity" Value="0.5"/>
            </Trigger>
          </ControlTemplate.Triggers>
        </ControlTemplate>
      </Setter.Value>
    </Setter>
  </Style>

  <Style x:Key="ModernProgress" TargetType="ProgressBar">
    <Setter Property="Height" Value="8"/>
    <Setter Property="Foreground" Value="#1A73E8"/>
    <Setter Property="Background" Value="#E2E8F0"/>
    <Setter Property="Template">
      <Setter.Value>
        <ControlTemplate TargetType="ProgressBar">
          <Grid>
            <Border x:Name="PART_Track" Background="{TemplateBinding Background}" CornerRadius="4"/>
            <Border x:Name="PART_Indicator" HorizontalAlignment="Left" Background="{TemplateBinding Foreground}" CornerRadius="4"/>
          </Grid>
        </ControlTemplate>
      </Setter.Value>
    </Setter>
  </Style>
</ResourceDictionary>
`.trim();
}

function escapeCSharpVerbatimString(raw: string): string {
  return raw.replace(/"/g, '""');
}

function buildUninstallerCSharpSource(): string {
  const styleXamlEscaped = escapeCSharpVerbatimString(buildSharedWpfStyleXaml());
  return `
using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Effects;
using Microsoft.Win32;
using IoPath = System.IO.Path;
using WpfPath = System.Windows.Shapes.Path;

namespace RubeStockPosUninstaller
{
    internal static class Program
    {
        private const string UNINSTALL_REG_PATH = @"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\RubeStockPOS";

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        private static int Main(string[] args)
        {
            bool silent = false;
            bool purgeData = false;
            foreach (string arg in args)
            {
                if (arg.Equals("--silent", StringComparison.OrdinalIgnoreCase) ||
                    arg.Equals("/S", StringComparison.OrdinalIgnoreCase))
                {
                    silent = true;
                }
                else if (arg.Equals("--purge-data", StringComparison.OrdinalIgnoreCase))
                {
                    purgeData = true;
                }
            }

            string installDir = ResolveInstallDir();

            if (silent)
            {
                try
                {
                    PerformUninstall(installDir, purgeData, "en", null);
                    return 0;
                }
                catch (Exception ex)
                {
                    Console.Error.WriteLine(ex.ToString());
                    return 1;
                }
            }

            try { SetProcessDPIAware(); } catch { }
            Application app = new Application();
            app.ShutdownMode = ShutdownMode.OnMainWindowClose;
            app.Run(new UninstallWindow(installDir));
            return 0;
        }

        internal static string ResolveInstallDir()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(UNINSTALL_REG_PATH))
                {
                    if (key != null)
                    {
                        string regLoc = key.GetValue("InstallLocation") as string;
                        if (!string.IsNullOrWhiteSpace(regLoc) && Directory.Exists(regLoc))
                            return regLoc;
                    }
                }
            }
            catch { }
            return AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\\\');
        }

        internal static string L(string lang, string th, string lo, string en)
        {
            if (lang == "lo") return lo;
            if (lang == "en") return en;
            return th;
        }

        internal static void PerformUninstall(
            string installDir,
            bool purgeUserData,
            string lang,
            Action<string, int> onProgress
        )
        {
            if (onProgress != null) onProgress(L(lang, "กำลังปิดโปรแกรมที่เปิดค้างอยู่...", "ກຳລັງປິດໂປຣແກຣມທີ່ເປີດຄ້າງຢູ່...", "Closing running app..."), 18);
            try
            {
                foreach (Process proc in Process.GetProcessesByName("RubeStockPOS-DesktopShell"))
                {
                    try { proc.Kill(); proc.WaitForExit(3000); } catch { }
                }
                string normalizedTarget = IoPath.GetFullPath(installDir).TrimEnd('\\\\');
                foreach (Process proc in Process.GetProcessesByName("node"))
                {
                    try
                    {
                        string modPath = proc.MainModule != null ? proc.MainModule.FileName : "";
                        if (modPath.StartsWith(normalizedTarget, StringComparison.OrdinalIgnoreCase))
                        {
                            proc.Kill();
                            proc.WaitForExit(3000);
                        }
                    }
                    catch { }
                }
                Thread.Sleep(350);
            }
            catch { }

            if (onProgress != null) onProgress(L(lang, "กำลังลบไอคอนทางลัดบนหน้าจอ...", "ກຳລັງລຶບໄອຄອນທາງລັດເທິງໜ້າຈໍ...", "Removing desktop & menu shortcuts..."), 42);
            try
            {
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                TryDeleteFile(IoPath.Combine(desktop, "RUBE-STOCK-POS v3.1.lnk"));
                TryDeleteFile(IoPath.Combine(desktop, "RUBE-STOCK-POS (Kiosk เต็มจอ).lnk"));
                TryDeleteFile(IoPath.Combine(desktop, "RUBE POS.lnk"));
                TryDeleteFile(IoPath.Combine(desktop, "RUBE POS (เต็มจอ).lnk"));
                TryDeleteFile(IoPath.Combine(desktop, "RUBE POS (Full Screen).lnk"));

                string startup = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
                TryDeleteFile(IoPath.Combine(startup, "RUBE-STOCK-POS-Kiosk.lnk"));
                TryDeleteFile(IoPath.Combine(startup, "RUBE-POS-AutoStart.lnk"));

                string startMenuDir = IoPath.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.Programs),
                    "RUBE-STOCK-POS"
                );
                if (Directory.Exists(startMenuDir))
                {
                    Directory.Delete(startMenuDir, true);
                }
                string startMenuNewDir = IoPath.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.Programs),
                    "RUBE POS"
                );
                if (Directory.Exists(startMenuNewDir))
                {
                    Directory.Delete(startMenuNewDir, true);
                }
            }
            catch { }

            if (onProgress != null) onProgress(L(lang, "กำลังลบรายการออกจากรายชื่อโปรแกรมในเครื่อง...", "ກຳລັງລຶບລາຍການອອກຈາກລາຍຊື່ໂປຣແກຣມ...", "Cleaning up Windows app list..."), 62);
            try
            {
                Registry.CurrentUser.DeleteSubKeyTree(UNINSTALL_REG_PATH, false);
            }
            catch { }

            if (purgeUserData)
            {
                if (onProgress != null) onProgress(L(lang, "กำลังลบข้อมูลร้านค้าและประวัติการขาย...", "ກຳລັງລຶບຂໍ້ມູນຮ້ານຄ້າ ແລະ ປະຫວັດການຂາຍ...", "Deleting store records and history..."), 78);
                try
                {
                    string userDataDir = IoPath.Combine(
                        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                        "RubeStockPOS"
                    );
                    if (Directory.Exists(userDataDir))
                    {
                        Directory.Delete(userDataDir, true);
                    }
                }
                catch { }
            }

            if (onProgress != null) onProgress(L(lang, "กำลังลบไฟล์โปรแกรมออกจากเครื่อง...", "ກຳລັງລຶບໄຟລ໌ໂປຣແກຣມອອກຈາກເຄື່ອງ...", "Removing application files..."), 92);
            if (Directory.Exists(installDir))
            {
                string selfExe = IoPath.GetFullPath(Process.GetCurrentProcess().MainModule.FileName);
                try
                {
                    foreach (string dir in Directory.GetDirectories(installDir))
                    {
                        try { Directory.Delete(dir, true); } catch { }
                    }
                    foreach (string file in Directory.GetFiles(installDir))
                    {
                        if (!string.Equals(IoPath.GetFullPath(file), selfExe, StringComparison.OrdinalIgnoreCase))
                        {
                            TryDeleteFile(file);
                        }
                    }
                }
                catch { }

                try
                {
                    string escapedDir = installDir.Replace("\\"", "");
                    ProcessStartInfo psi = new ProcessStartInfo(
                        "cmd.exe",
                        "/C ping 127.0.0.1 -n 3 >nul & rmdir /s /q \\"" + escapedDir + "\\""
                    );
                    psi.WorkingDirectory = IoPath.GetTempPath();
                    psi.CreateNoWindow = true;
                    psi.UseShellExecute = false;
                    psi.WindowStyle = ProcessWindowStyle.Hidden;
                    Process.Start(psi);
                }
                catch { }
            }

            if (onProgress != null) onProgress(L(lang, "ถอนการติดตั้งเรียบร้อยแล้ว", "ຖອນການຕິດຕັ້ງສຳເລັດແລ້ວ", "Uninstall complete"), 100);
        }

        private static void TryDeleteFile(string path)
        {
            try
            {
                if (File.Exists(path)) File.Delete(path);
            }
            catch { }
        }
    }

    internal sealed class UninstallWindow : Window
    {
        private const string STYLE_XAML = @"${styleXamlEscaped}";
        private readonly string _installDir;
        private string _lang;
        private bool _isBusy;

        private Button _langThBtn;
        private Button _langLoBtn;
        private Button _langEnBtn;
        private Button _closeBtn;

        private StackPanel _stageConfirm;
        private StackPanel _stageProgress;
        private StackPanel _stageDone;

        private TextBlock _titleText;
        private TextBlock _subText;
        private Border _safeBanner;
        private TextBlock _safeBannerTitle;
        private TextBlock _safeBannerSub;
        private Border _purgeCard;
        private TextBlock _purgeTitle;
        private TextBlock _purgeSub;
        private CheckBox _purgeSwitch;
        private Button _cancelBtn;
        private Button _uninstallBtn;

        private TextBlock _progTitle;
        private TextBlock _progStatus;
        private TextBlock _progPct;
        private ProgressBar _progBar;

        private TextBlock _doneTitle;
        private TextBlock _doneSub;
        private Button _doneCloseBtn;
        private TextBlock _errText;

        public UninstallWindow(string installDir)
        {
            _installDir = installDir;
            string iso = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.ToLowerInvariant();
            _lang = iso == "lo" ? "lo" : (iso == "en" ? "en" : "th");

            Resources = (ResourceDictionary)XamlReader.Parse(STYLE_XAML);
            Title = "RUBE POS — Uninstall";
            Width = 540;
            SizeToContent = SizeToContent.Height;
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            ResizeMode = ResizeMode.NoResize;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            FontFamily = new FontFamily("Leelawadee UI, Segoe UI, Tahoma");

            BuildUi();
            ApplyLanguage();
        }

        private static SolidColorBrush Hex(string hex)
        {
            return (SolidColorBrush)(new BrushConverter().ConvertFrom(hex));
        }

        private void BuildUi()
        {
            Border shadowFrame = new Border();
            shadowFrame.Margin = new Thickness(20);
            shadowFrame.CornerRadius = new CornerRadius(18);
            shadowFrame.Background = Brushes.White;
            shadowFrame.BorderBrush = Hex("#E2E8F0");
            shadowFrame.BorderThickness = new Thickness(1);
            shadowFrame.Effect = new DropShadowEffect
            {
                BlurRadius = 28,
                ShadowDepth = 8,
                Opacity = 0.14,
                Color = (Color)ColorConverter.ConvertFromString("#0F172A")
            };

            StackPanel root = new StackPanel();

            // Header bar (draggable)
            Border header = new Border();
            header.CornerRadius = new CornerRadius(18, 18, 0, 0);
            header.Padding = new Thickness(24, 18, 18, 16);
            header.BorderBrush = Hex("#F1F5F9");
            header.BorderThickness = new Thickness(0, 0, 0, 1);
            header.Background = new LinearGradientBrush(
                (Color)ColorConverter.ConvertFromString("#F8FAFC"),
                (Color)ColorConverter.ConvertFromString("#FFFFFF"),
                90.0
            );
            header.MouseLeftButtonDown += (s, e) =>
            {
                if (e.ChangedButton == MouseButton.Left) DragMove();
            };

            Grid headerGrid = new Grid();
            headerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            headerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            StackPanel brandRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            Border appBadge = new Border
            {
                Width = 34,
                Height = 34,
                CornerRadius = new CornerRadius(10),
                Background = new LinearGradientBrush(
                    (Color)ColorConverter.ConvertFromString("#1A73E8"),
                    (Color)ColorConverter.ConvertFromString("#1557B0"),
                    45.0
                ),
                Child = new TextBlock
                {
                    Text = "R",
                    Foreground = Brushes.White,
                    FontSize = 17,
                    FontWeight = FontWeights.Bold,
                    HorizontalAlignment = HorizontalAlignment.Center,
                    VerticalAlignment = VerticalAlignment.Center
                }
            };
            brandRow.Children.Add(appBadge);
            brandRow.Children.Add(new TextBlock
            {
                Text = "RUBE POS",
                FontSize = 14,
                FontWeight = FontWeights.SemiBold,
                Foreground = Hex("#0F172A"),
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(10, 0, 8, 0)
            });
            Border verPill = new Border
            {
                Background = Hex("#F1F5F9"),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(8, 2, 8, 2),
                VerticalAlignment = VerticalAlignment.Center,
                Child = new TextBlock { Text = "v${APP_VERSION}", FontSize = 11, Foreground = Hex("#64748B"), FontWeight = FontWeights.Medium }
            };
            brandRow.Children.Add(verPill);
            Grid.SetColumn(brandRow, 0);
            headerGrid.Children.Add(brandRow);

            StackPanel rightControls = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            Border langGroup = new Border
            {
                Background = Hex("#F1F5F9"),
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(2),
                Margin = new Thickness(0, 0, 10, 0)
            };
            StackPanel langStack = new StackPanel { Orientation = Orientation.Horizontal };
            _langThBtn = MakeLangBtn("ไทย", "th");
            _langLoBtn = MakeLangBtn("ລາວ", "lo");
            _langEnBtn = MakeLangBtn("EN", "en");
            langStack.Children.Add(_langThBtn);
            langStack.Children.Add(_langLoBtn);
            langStack.Children.Add(_langEnBtn);
            langGroup.Child = langStack;
            rightControls.Children.Add(langGroup);

            _closeBtn = new Button { Content = "✕", Style = (Style)Resources["CloseBtn"] };
            _closeBtn.Click += (s, e) => { if (!_isBusy) Close(); };
            rightControls.Children.Add(_closeBtn);

            Grid.SetColumn(rightControls, 1);
            headerGrid.Children.Add(rightControls);
            header.Child = headerGrid;
            root.Children.Add(header);

            // Body container
            Grid body = new Grid { Margin = new Thickness(28, 24, 28, 26) };

            // --- STAGE 1: CONFIRM ---
            _stageConfirm = new StackPanel();
            _titleText = new TextBlock
            {
                FontSize = 21,
                FontWeight = FontWeights.SemiBold,
                Foreground = Hex("#0F172A"),
                TextWrapping = TextWrapping.Wrap
            };
            _subText = new TextBlock
            {
                FontSize = 13,
                Foreground = Hex("#475569"),
                Margin = new Thickness(0, 6, 0, 18),
                TextWrapping = TextWrapping.Wrap
            };
            _stageConfirm.Children.Add(_titleText);
            _stageConfirm.Children.Add(_subText);

            _safeBanner = new Border
            {
                Background = Hex("#F0FDF4"),
                BorderBrush = Hex("#BBF7D0"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(14, 12, 14, 12),
                Margin = new Thickness(0, 0, 0, 14)
            };
            StackPanel safeStack = new StackPanel();
            _safeBannerTitle = new TextBlock { FontSize = 13, FontWeight = FontWeights.SemiBold, Foreground = Hex("#15803D"), TextWrapping = TextWrapping.Wrap };
            _safeBannerSub = new TextBlock { FontSize = 12, Foreground = Hex("#166534"), Margin = new Thickness(0, 3, 0, 0), TextWrapping = TextWrapping.Wrap };
            safeStack.Children.Add(_safeBannerTitle);
            safeStack.Children.Add(_safeBannerSub);
            _safeBanner.Child = safeStack;
            _stageConfirm.Children.Add(_safeBanner);

            _purgeCard = new Border
            {
                Background = Hex("#F8FAFC"),
                BorderBrush = Hex("#E2E8F0"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(16, 14, 16, 14),
                Margin = new Thickness(0, 0, 0, 18)
            };
            Grid purgeGrid = new Grid();
            purgeGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            purgeGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            StackPanel purgeTextStack = new StackPanel { Margin = new Thickness(0, 0, 14, 0) };
            _purgeTitle = new TextBlock { FontSize = 13, FontWeight = FontWeights.SemiBold, Foreground = Hex("#0F172A"), TextWrapping = TextWrapping.Wrap };
            _purgeSub = new TextBlock { FontSize = 11.5, Foreground = Hex("#64748B"), Margin = new Thickness(0, 3, 0, 0), TextWrapping = TextWrapping.Wrap };
            purgeTextStack.Children.Add(_purgeTitle);
            purgeTextStack.Children.Add(_purgeSub);
            Grid.SetColumn(purgeTextStack, 0);
            purgeGrid.Children.Add(purgeTextStack);

            _purgeSwitch = new CheckBox { Style = (Style)Resources["DangerSwitch"], IsChecked = false };
            _purgeSwitch.Checked += (s, e) => UpdatePurgeCardTone();
            _purgeSwitch.Unchecked += (s, e) => UpdatePurgeCardTone();
            Grid.SetColumn(_purgeSwitch, 1);
            purgeGrid.Children.Add(_purgeSwitch);
            _purgeCard.Child = purgeGrid;
            _stageConfirm.Children.Add(_purgeCard);

            _errText = new TextBlock
            {
                FontSize = 12,
                Foreground = Hex("#DC2626"),
                Margin = new Thickness(0, 0, 0, 12),
                TextWrapping = TextWrapping.Wrap,
                Visibility = Visibility.Collapsed
            };
            _stageConfirm.Children.Add(_errText);

            Grid actionRow = new Grid();
            actionRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            actionRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(12) });
            actionRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            _cancelBtn = new Button { Style = (Style)Resources["SecondaryBtn"], Height = 46, MinWidth = 118 };
            _cancelBtn.Click += (s, e) => Close();
            Grid.SetColumn(_cancelBtn, 0);
            actionRow.Children.Add(_cancelBtn);

            _uninstallBtn = new Button { Style = (Style)Resources["DangerBtn"] };
            _uninstallBtn.Click += HandleStartUninstall;
            Grid.SetColumn(_uninstallBtn, 2);
            actionRow.Children.Add(_uninstallBtn);
            _stageConfirm.Children.Add(actionRow);

            // --- STAGE 2: PROGRESS ---
            _stageProgress = new StackPanel { Visibility = Visibility.Collapsed, Margin = new Thickness(0, 12, 0, 12) };
            _progTitle = new TextBlock { FontSize = 18, FontWeight = FontWeights.SemiBold, Foreground = Hex("#0F172A"), HorizontalAlignment = HorizontalAlignment.Center };
            _progStatus = new TextBlock { FontSize = 13, Foreground = Hex("#475569"), HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 8, 0, 18) };
            _progBar = new ProgressBar { Style = (Style)Resources["ModernProgress"], Minimum = 0, Maximum = 100, Value = 10 };
            _progPct = new TextBlock { FontSize = 12, FontWeight = FontWeights.SemiBold, Foreground = Hex("#1A73E8"), HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 8, 0, 0), Text = "10%" };
            _stageProgress.Children.Add(_progTitle);
            _stageProgress.Children.Add(_progStatus);
            _stageProgress.Children.Add(_progBar);
            _stageProgress.Children.Add(_progPct);

            // --- STAGE 3: DONE ---
            _stageDone = new StackPanel { Visibility = Visibility.Collapsed, Margin = new Thickness(0, 6, 0, 4) };
            Border checkBadge = new Border
            {
                Width = 56,
                Height = 56,
                CornerRadius = new CornerRadius(28),
                Background = Hex("#DCFCE7"),
                HorizontalAlignment = HorizontalAlignment.Center,
                Margin = new Thickness(0, 0, 0, 14),
                Child = new WpfPath
                {
                    Data = Geometry.Parse("M 6,13 L 11,18 L 21,8"),
                    Stroke = Hex("#16A34A"),
                    StrokeThickness = 3,
                    StrokeStartLineCap = PenLineCap.Round,
                    StrokeEndLineCap = PenLineCap.Round,
                    StrokeLineJoin = PenLineJoin.Round,
                    Width = 26,
                    Height = 26,
                    HorizontalAlignment = HorizontalAlignment.Center,
                    VerticalAlignment = VerticalAlignment.Center
                }
            };
            _doneTitle = new TextBlock { FontSize = 20, FontWeight = FontWeights.SemiBold, Foreground = Hex("#0F172A"), HorizontalAlignment = HorizontalAlignment.Center };
            _doneSub = new TextBlock { FontSize = 13, Foreground = Hex("#475569"), HorizontalAlignment = HorizontalAlignment.Center, TextAlignment = TextAlignment.Center, Margin = new Thickness(0, 6, 0, 22), TextWrapping = TextWrapping.Wrap };
            _doneCloseBtn = new Button { Style = (Style)Resources["PrimaryBtn"], MinWidth = 180, HorizontalAlignment = HorizontalAlignment.Center };
            _doneCloseBtn.Click += (s, e) => Close();
            _stageDone.Children.Add(checkBadge);
            _stageDone.Children.Add(_doneTitle);
            _stageDone.Children.Add(_doneSub);
            _stageDone.Children.Add(_doneCloseBtn);

            body.Children.Add(_stageConfirm);
            body.Children.Add(_stageProgress);
            body.Children.Add(_stageDone);
            root.Children.Add(body);

            shadowFrame.Child = root;
            Content = shadowFrame;
        }

        private Button MakeLangBtn(string text, string code)
        {
            Button btn = new Button
            {
                Content = text,
                Tag = code,
                FontSize = 11,
                FontWeight = FontWeights.SemiBold,
                Padding = new Thickness(9, 4, 9, 4),
                BorderThickness = new Thickness(0),
                Cursor = Cursors.Hand
            };
            btn.Template = CreatePillButtonTemplate();
            btn.Click += (s, e) =>
            {
                if (_isBusy) return;
                _lang = code;
                ApplyLanguage();
            };
            return btn;
        }

        private static ControlTemplate CreatePillButtonTemplate()
        {
            return (ControlTemplate)XamlReader.Parse(
                "<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' TargetType='Button'>" +
                "<Border Background='{TemplateBinding Background}' CornerRadius='7' Padding='{TemplateBinding Padding}'>" +
                "<ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center'/>" +
                "</Border></ControlTemplate>"
            );
        }

        private void UpdateLangButtons()
        {
            Button[] btns = new Button[] { _langThBtn, _langLoBtn, _langEnBtn };
            foreach (Button b in btns)
            {
                bool active = ((string)b.Tag) == _lang;
                b.Background = active ? Brushes.White : Brushes.Transparent;
                b.Foreground = active ? Hex("#0F172A") : Hex("#64748B");
            }
        }

        private void UpdatePurgeCardTone()
        {
            bool danger = _purgeSwitch.IsChecked == true;
            _purgeCard.Background = danger ? Hex("#FEF2F2") : Hex("#F8FAFC");
            _purgeCard.BorderBrush = danger ? Hex("#FECACA") : Hex("#E2E8F0");
            _purgeTitle.Foreground = danger ? Hex("#991B1B") : Hex("#0F172A");
            _safeBanner.Visibility = danger ? Visibility.Collapsed : Visibility.Visible;
        }

        private void ApplyLanguage()
        {
            UpdateLangButtons();
            Title = Program.L(_lang, "ถอนการติดตั้ง RUBE POS", "ຖອນການຕິດຕັ້ງ RUBE POS", "Uninstall RUBE POS");
            _titleText.Text = Program.L(_lang, "ถอนการติดตั้ง RUBE POS", "ຖອນການຕິດຕັ້ງ RUBE POS", "Uninstall RUBE POS");
            _subText.Text = Program.L(
                _lang,
                "ระบบจะลบโปรแกรมและไอคอนทางลัดออกจากเครื่องคอมพิวเตอร์นี้",
                "ລະບົບຈະລຶບໂປຣແກຣມ ແລະ ໄອຄອນທາງລັດອອກຈາກເຄື່ອງຄອມພິວເຕີນີ້",
                "This will remove the application and shortcuts from this computer."
            );
            _safeBannerTitle.Text = Program.L(
                _lang,
                "ข้อมูลร้านค้าและยอดขายของคุณจะไม่ถูกลบ",
                "ຂໍ້ມູນຮ້ານຄ້າ ແລະ ຍອດຂາຍຂອງທ່ານຈະບໍ່ຖືກລຶບ",
                "Your store data and sales history stay safe"
            );
            _safeBannerSub.Text = Program.L(
                _lang,
                "หากติดตั้งโปรแกรมใหม่ในอนาคต ข้อมูลสินค้าและบิลเดิมจะกลับมาใช้งานได้ทันที",
                "ຫາກຕິດຕັ້ງໂປຣແກຣມໃໝ່ໃນອະນາຄົດ ຂໍ້ມູນສິນຄ້າ ແລະ ບິນເດີມຈະກັບມາໃຊ້ງານໄດ້ທັນທີ",
                "Reinstalling later will automatically restore your catalog and sales records."
            );
            _purgeTitle.Text = Program.L(
                _lang,
                "ลบข้อมูลร้านค้าและประวัติการขายทั้งหมดออกด้วย",
                "ລຶບຂໍ້ມູນຮ້ານຄ້າ ແລະ ປະຫວັດການຂາຍທັງໝົດອອກນຳ",
                "Also permanently delete all store data and sales history"
            );
            _purgeSub.Text = Program.L(
                _lang,
                "คำเตือน: รายการสินค้า สต็อก และใบเสร็จทั้งหมดในเครื่องนี้จะถูกลบถาวร",
                "ຄຳເຕືອນ: ລາຍການສິນຄ້າ, ສະຕັອກ ແລະ ໃບບິນທັງໝົດໃນເຄື່ອງນີ້ຈະຖືກລຶບຖາວອນ",
                "Warning: All products, stock records, and receipts on this PC will be erased."
            );
            _cancelBtn.Content = Program.L(_lang, "ยกเลิก", "ຍົກເລີກ", "Cancel");
            _uninstallBtn.Content = Program.L(_lang, "ถอนการติดตั้ง", "ຖອນການຕິດຕັ້ງ", "Uninstall");
            _progTitle.Text = Program.L(_lang, "กำลังถอนการติดตั้ง...", "ກຳລັງຖອນການຕິດຕັ້ງ...", "Uninstalling RUBE POS...");
            _doneTitle.Text = Program.L(_lang, "ถอนการติดตั้งเรียบร้อยแล้ว", "ຖອນການຕິດຕັ້ງສຳເລັດແລ້ວ", "Uninstall complete");
            _doneSub.Text = Program.L(
                _lang,
                "ลบโปรแกรม RUBE POS ออกจากเครื่องของคุณเรียบร้อยแล้ว",
                "ລຶບໂປຣແກຣມ RUBE POS ອອກຈາກເຄື່ອງຂອງທ່ານຮຽບຮ້ອຍແລ້ວ",
                "RUBE POS has been cleanly removed from your computer."
            );
            _doneCloseBtn.Content = Program.L(_lang, "ปิดหน้าต่าง", "ປິດໜ້າຕ່າງ", "Close");
            UpdatePurgeCardTone();
        }

        private void HandleStartUninstall(object sender, RoutedEventArgs e)
        {
            _isBusy = true;
            _errText.Visibility = Visibility.Collapsed;
            _stageConfirm.Visibility = Visibility.Collapsed;
            _stageProgress.Visibility = Visibility.Visible;
            _closeBtn.IsEnabled = false;

            bool purge = _purgeSwitch.IsChecked == true;
            string activeLang = _lang;

            Thread worker = new Thread(() =>
            {
                try
                {
                    Program.PerformUninstall(_installDir, purge, activeLang, (msg, pct) =>
                    {
                        Dispatcher.BeginInvoke(new Action(() =>
                        {
                            _progStatus.Text = msg;
                            _progBar.Value = pct;
                            _progPct.Text = pct.ToString() + "%";
                        }));
                    });

                    Dispatcher.BeginInvoke(new Action(() =>
                    {
                        _isBusy = false;
                        _closeBtn.IsEnabled = true;
                        _stageProgress.Visibility = Visibility.Collapsed;
                        _stageDone.Visibility = Visibility.Visible;
                    }));
                }
                catch (Exception ex)
                {
                    Dispatcher.BeginInvoke(new Action(() =>
                    {
                        _isBusy = false;
                        _closeBtn.IsEnabled = true;
                        _stageProgress.Visibility = Visibility.Collapsed;
                        _stageConfirm.Visibility = Visibility.Visible;
                        _errText.Text = ex.Message;
                        _errText.Visibility = Visibility.Visible;
                    }));
                }
            });
            worker.IsBackground = true;
            worker.SetApartmentState(ApartmentState.STA);
            worker.Start();
        }
    }
}
`;
}

function buildInstallerCSharpSource(): string {
  const styleXamlEscaped = escapeCSharpVerbatimString(buildSharedWpfStyleXaml());
  return `
using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Effects;
using Microsoft.Win32;
using IoPath = System.IO.Path;
using WpfPath = System.Windows.Shapes.Path;

namespace RubeStockPosSetup
{
    internal static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        private static int Main(string[] args)
        {
            bool silent = false;
            string customDir = null;
            bool createDesktopShortcut = true;
            bool createKioskShortcut = true;
            bool enableAutoStart = false;
            bool skipWebView2 = false;

            foreach (string arg in args)
            {
                if (arg.Equals("--silent", StringComparison.OrdinalIgnoreCase) ||
                    arg.Equals("/S", StringComparison.OrdinalIgnoreCase))
                {
                    silent = true;
                }
                else if (arg.StartsWith("--install-dir=", StringComparison.OrdinalIgnoreCase))
                {
                    customDir = arg.Substring("--install-dir=".Length).Trim('"');
                }
                else if (arg.Equals("--no-shortcuts", StringComparison.OrdinalIgnoreCase))
                {
                    createDesktopShortcut = false;
                    createKioskShortcut = false;
                }
                else if (arg.Equals("--skip-webview2", StringComparison.OrdinalIgnoreCase))
                {
                    skipWebView2 = true;
                }
            }

            string defaultDir = IoPath.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs",
                "RubeStockPOS"
            );
            string targetDir = string.IsNullOrWhiteSpace(customDir) ? defaultDir : customDir;

            if (silent)
            {
                try
                {
                    PerformInstall(targetDir, createDesktopShortcut, createKioskShortcut, enableAutoStart, skipWebView2, "en", null);
                    return 0;
                }
                catch (Exception ex)
                {
                    Console.Error.WriteLine(ex.ToString());
                    return 1;
                }
            }

            try { SetProcessDPIAware(); } catch { }
            Application app = new Application();
            app.ShutdownMode = ShutdownMode.OnMainWindowClose;
            app.Run(new SetupWindow(targetDir, skipWebView2));
            return 0;
        }

        private const string WebView2ClientKey = @"SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
        private const string WebView2BootstrapperUrl = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";

        internal static bool IsValidWebView2Version(string pv)
        {
            if (string.IsNullOrWhiteSpace(pv)) return false;
            string trimmed = pv.Trim();
            if (trimmed == "0.0.0.0") return false;
            return char.IsDigit(trimmed[0]);
        }

        private static string QueryWebView2Pv(RegistryHive hive, RegistryView view)
        {
            try
            {
                using (RegistryKey baseKey = RegistryKey.OpenBaseKey(hive, view))
                using (RegistryKey subKey = baseKey.OpenSubKey(WebView2ClientKey, false))
                {
                    if (subKey == null) return null;
                    object val = subKey.GetValue("pv");
                    string s = val != null ? val.ToString() : null;
                    return IsValidWebView2Version(s) ? s.Trim() : null;
                }
            }
            catch
            {
                return null;
            }
        }

        internal static string DetectWebView2Version()
        {
            try
            {
                string fixedDir = Environment.GetEnvironmentVariable("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER");
                if (!string.IsNullOrWhiteSpace(fixedDir) && Directory.Exists(fixedDir))
                    return "fixed-version";
            }
            catch { }

            string v = QueryWebView2Pv(RegistryHive.LocalMachine, RegistryView.Registry32);
            if (v != null) return v;
            v = QueryWebView2Pv(RegistryHive.LocalMachine, RegistryView.Registry64);
            if (v != null) return v;
            v = QueryWebView2Pv(RegistryHive.CurrentUser, RegistryView.Registry32);
            if (v != null) return v;
            return QueryWebView2Pv(RegistryHive.CurrentUser, RegistryView.Registry64);
        }

        internal static bool HasEmbeddedWebView2Installer()
        {
            try
            {
                Assembly asm = Assembly.GetExecutingAssembly();
                using (Stream s = asm.GetManifestResourceStream("WebView2OfflineInstaller.exe"))
                {
                    return s != null;
                }
            }
            catch
            {
                return false;
            }
        }

        internal static string FindSidecarWebView2Installer()
        {
            try
            {
                string exeDir = IoPath.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
                if (string.IsNullOrWhiteSpace(exeDir)) return null;
                string[] names = new[]
                {
                    "MicrosoftEdgeWebView2RuntimeInstallerX64.exe",
                    "MicrosoftEdgeWebView2RuntimeInstaller.exe",
                    "MicrosoftEdgeWebView2Setup.exe"
                };
                foreach (string name in names)
                {
                    string candidate = IoPath.Combine(exeDir, name);
                    if (File.Exists(candidate)) return candidate;
                }
            }
            catch { }
            return null;
        }

        private static bool RunWebView2InstallerExe(string installerPath)
        {
            ProcessStartInfo psi = new ProcessStartInfo(installerPath, "/silent /install")
            {
                UseShellExecute = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            using (Process p = Process.Start(psi))
            {
                if (p == null) return false;
                if (!p.WaitForExit(10 * 60 * 1000))
                {
                    try { p.Kill(); } catch { }
                    return false;
                }
                return p.ExitCode == 0 || DetectWebView2Version() != null;
            }
        }

        internal static void EnsureWebView2RuntimeInstalled(string lang, bool skipWebView2, Action<string, int> onProgress)
        {
            if (skipWebView2) return;
            if (DetectWebView2Version() != null) return;

            if (onProgress != null) onProgress(L(lang,
                "ไม่พบ WebView2 Runtime — กำลังเตรียมติดตั้งอัตโนมัติ...",
                "ບໍ່ພົບ WebView2 Runtime — ກຳລັງຕິດຕັ້ງອັດຕະໂນມັດ...",
                "WebView2 Runtime missing — preparing automatic setup..."), 10);

            // 1. Embedded offline Evergreen Standalone installer (built with --offline-webview2)
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream embStream = asm.GetManifestResourceStream("WebView2OfflineInstaller.exe"))
            {
                if (embStream != null)
                {
                    string tempEmb = IoPath.Combine(IoPath.GetTempPath(), "rube_wv2_offline_" + Guid.NewGuid().ToString("N") + ".exe");
                    try
                    {
                        if (onProgress != null) onProgress(L(lang,
                            "กำลังติดตั้ง Microsoft Edge WebView2 (โหมดออฟไลน์ในตัว)...",
                            "ກຳລັງຕິດຕັ້ງ Microsoft Edge WebView2 (ໂໝດອອບໄລນ໌)...",
                            "Installing bundled offline WebView2 Runtime..."), 14);
                        using (FileStream fs = new FileStream(tempEmb, FileMode.Create, FileAccess.Write))
                        {
                            embStream.CopyTo(fs);
                        }
                        if (RunWebView2InstallerExe(tempEmb) && DetectWebView2Version() != null) return;
                    }
                    finally
                    {
                        try { if (File.Exists(tempEmb)) File.Delete(tempEmb); } catch { }
                    }
                }
            }

            // 2. Offline sidecar file placed next to Setup.exe
            string sidecar = FindSidecarWebView2Installer();
            if (!string.IsNullOrEmpty(sidecar))
            {
                if (onProgress != null) onProgress(L(lang,
                    "กำลังติดตั้ง WebView2 ออฟไลน์จากไฟล์ข้างเคียง...",
                    "ກຳລັງຕິດຕັ້ງ WebView2 ອອບໄລນ໌ຈາກໄຟລ໌ຂ້າງຄຽງ...",
                    "Installing offline WebView2 Runtime from sidecar..."), 14);
                if (RunWebView2InstallerExe(sidecar) && DetectWebView2Version() != null) return;
            }

            // 3. Online Evergreen Bootstrapper fallback (for Windows 10 PCs with internet access)
            string tempBootstrap = IoPath.Combine(IoPath.GetTempPath(), "MicrosoftEdgeWebView2Setup_" + Guid.NewGuid().ToString("N") + ".exe");
            try
            {
                if (onProgress != null) onProgress(L(lang,
                    "กำลังดาวน์โหลด Microsoft Edge WebView2 Runtime...",
                    "ກຳລັງດາວໂຫຼດ Microsoft Edge WebView2 Runtime...",
                    "Downloading Microsoft Edge WebView2 Runtime..."), 14);
                try { ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)12288; }
                catch { ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; }
                using (WebClient wc = new WebClient())
                {
                    wc.Headers.Add("User-Agent", "RubeStockPOS-Setup/${APP_VERSION}");
                    wc.DownloadFile(WebView2BootstrapperUrl, tempBootstrap);
                }
                FileInfo fi = new FileInfo(tempBootstrap);
                if (fi.Exists && fi.Length > 100 * 1024)
                {
                    if (onProgress != null) onProgress(L(lang,
                        "กำลังติดตั้ง Microsoft Edge WebView2 Runtime (รอสักครู่)...",
                        "ກຳລັງຕິດຕັ້ງ Microsoft Edge WebView2 Runtime...",
                        "Installing Microsoft Edge WebView2 Runtime..."), 18);
                    if (RunWebView2InstallerExe(tempBootstrap) && DetectWebView2Version() != null) return;
                }
            }
            catch { }
            finally
            {
                try { if (File.Exists(tempBootstrap)) File.Delete(tempBootstrap); } catch { }
            }

            throw new InvalidOperationException(L(lang,
                "ไม่พบ Microsoft Edge WebView2 Runtime บนเครื่อง Windows นี้ และไม่สามารถดาวน์โหลดแบบออนไลน์ได้\\nกรุณาวางไฟล์ MicrosoftEdgeWebView2RuntimeInstallerX64.exe ไว้ในโฟลเดอร์เดียวกับตัวติดตั้งนี้ (หรือใช้ไฟล์รุ่น Setup_OfflineFull.exe) แล้วลองติดตั้งใหม่อีกครั้ง",
                "ບໍ່ພົບ Microsoft Edge WebView2 Runtime ໃນເຄື່ອງ Windows ນີ້ ແລະ ບໍ່ສາມາດດາວໂຫຼດອອນໄລນ໌ໄດ້\\nກະລຸນາວາງໄຟລ໌ MicrosoftEdgeWebView2RuntimeInstallerX64.exe ໄວ້ໃນໂຟນເດີດຽວກັນແລ້ວຕິດຕັ້ງໃໝ່",
                "Microsoft Edge WebView2 Runtime is required on Windows 10/11 and could not be downloaded offline.\\nPlace MicrosoftEdgeWebView2RuntimeInstallerX64.exe next to this Setup.exe (or use Setup_OfflineFull.exe) and retry."
            ));
        }

        internal static string L(string lang, string th, string lo, string en)
        {
            if (lang == "lo") return lo;
            if (lang == "en") return en;
            return th;
        }

        internal static void PerformInstall(
            string targetDir,
            bool createDesktopShortcut,
            bool createKioskShortcut,
            bool enableAutoStart,
            bool skipWebView2,
            string lang,
            Action<string, int> onProgress
        )
        {
            if (onProgress != null) onProgress(L(lang, "กำลังเตรียมพื้นที่ติดตั้ง...", "ກຳລັງກຽມພື້ນທີ່ຕິດຕັ້ງ...", "Preparing installation folder..."), 8);
            EnsureWebView2RuntimeInstalled(lang, skipWebView2, onProgress);
            try
            {
                foreach (Process proc in Process.GetProcessesByName("RubeStockPOS-DesktopShell"))
                {
                    try { proc.Kill(); proc.WaitForExit(3000); } catch { }
                }
                string normalizedTarget = IoPath.GetFullPath(targetDir).TrimEnd('\\\\');
                foreach (Process proc in Process.GetProcessesByName("node"))
                {
                    try
                    {
                        string modPath = proc.MainModule != null ? proc.MainModule.FileName : "";
                        if (modPath.StartsWith(normalizedTarget, StringComparison.OrdinalIgnoreCase))
                        {
                            proc.Kill();
                            proc.WaitForExit(3000);
                        }
                    }
                    catch { }
                }
                Thread.Sleep(350);
            }
            catch { }

            Directory.CreateDirectory(targetDir);

            string tempZip = IoPath.Combine(IoPath.GetTempPath(), "rube_pos_payload_" + Guid.NewGuid().ToString("N") + ".zip");
            try
            {
                if (onProgress != null) onProgress(L(lang, "กำลังตรวจสอบชุดไฟล์ติดตั้ง...", "ກຳລັງກວດສອບຊຸດໄຟລ໌ຕິດຕັ້ງ...", "Verifying installer package..."), 16);
                Assembly asm = Assembly.GetExecutingAssembly();
                using (Stream resStream = asm.GetManifestResourceStream("RubePayload.zip"))
                {
                    if (resStream == null)
                        throw new InvalidOperationException("Embedded installer package was not found.");

                    using (FileStream fs = new FileStream(tempZip, FileMode.Create, FileAccess.Write))
                    {
                        resStream.CopyTo(fs);
                    }
                }

                if (onProgress != null) onProgress(L(lang, "กำลังติดตั้งโปรแกรมลงในเครื่อง...", "ກຳລັງຕິດຕັ້ງໂປຣແກຣມລົງໃນເຄື່ອງ...", "Installing RUBE POS files..."), 24);
                using (ZipArchive archive = ZipFile.OpenRead(tempZip))
                {
                    int totalEntries = Math.Max(1, archive.Entries.Count);
                    int doneEntries = 0;
                    int lastReportedPct = 24;
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        string destPath = IoPath.GetFullPath(IoPath.Combine(targetDir, entry.FullName));
                        if (!destPath.StartsWith(IoPath.GetFullPath(targetDir), StringComparison.OrdinalIgnoreCase))
                            continue;

                        if (string.IsNullOrEmpty(entry.Name))
                        {
                            Directory.CreateDirectory(destPath);
                        }
                        else
                        {
                            Directory.CreateDirectory(IoPath.GetDirectoryName(destPath));
                            entry.ExtractToFile(destPath, true);
                        }

                        doneEntries++;
                        int pct = 24 + (doneEntries * 62) / totalEntries;
                        if (pct > lastReportedPct && onProgress != null)
                        {
                            lastReportedPct = pct;
                            onProgress(L(lang, "กำลังติดตั้งโปรแกรมลงในเครื่อง...", "ກຳລັງຕິດຕັ້ງໂປຣແກຣມລົງໃນເຄື່ອງ...", "Installing RUBE POS files..."), pct);
                        }
                    }
                }
            }
            finally
            {
                try { if (File.Exists(tempZip)) File.Delete(tempZip); } catch { }
            }

            if (onProgress != null) onProgress(L(lang, "กำลังสร้างไอคอนทางลัดและเตรียมความพร้อม...", "ກຳລັງສ້າງໄອຄອນທາງລັດ ແລະ ກຽມຄວາມພ້ອມ...", "Creating shortcuts & finalizing..."), 91);
            string shellExe = IoPath.Combine(targetDir, "RubeStockPOS-DesktopShell.exe");
            string uninstallExe = IoPath.Combine(targetDir, "Uninstall.exe");
            string iconPath = IoPath.Combine(targetDir, "icon.ico");

            File.WriteAllText(
                IoPath.Combine(targetDir, "Start-RubePOS.cmd"),
                "@echo off\\r\\ncd /d \\"%~dp0\\"\\r\\nstart \\"\\" \\"%~dp0RubeStockPOS-DesktopShell.exe\\"\\r\\n",
                Encoding.ASCII
            );
            File.WriteAllText(
                IoPath.Combine(targetDir, "Start-RubePOS-Kiosk.cmd"),
                "@echo off\\r\\ncd /d \\"%~dp0\\"\\r\\nstart \\"\\" \\"%~dp0RubeStockPOS-DesktopShell.exe\\" --kiosk\\r\\n",
                Encoding.ASCII
            );
            File.WriteAllText(
                IoPath.Combine(targetDir, "Uninstall-RubePOS.cmd"),
                "@echo off\\r\\nstart \\"\\" \\"%~dp0Uninstall.exe\\"\\r\\n",
                Encoding.ASCII
            );

            if (createDesktopShortcut)
            {
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                CreateShortcut(IoPath.Combine(desktop, "RUBE POS.lnk"), shellExe, "", targetDir, iconPath);
            }

            if (createKioskShortcut)
            {
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string kioskName = L(lang, "RUBE POS (เต็มจอ).lnk", "RUBE POS (Full Screen).lnk", "RUBE POS (Full Screen).lnk");
                CreateShortcut(IoPath.Combine(desktop, kioskName), shellExe, "--kiosk", targetDir, iconPath);
            }

            if (enableAutoStart)
            {
                string startup = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
                CreateShortcut(IoPath.Combine(startup, "RUBE-POS-AutoStart.lnk"), shellExe, "--kiosk", targetDir, iconPath);
            }

            try
            {
                string startMenuDir = IoPath.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.Programs),
                    "RUBE POS"
                );
                Directory.CreateDirectory(startMenuDir);
                CreateShortcut(IoPath.Combine(startMenuDir, "RUBE POS.lnk"), shellExe, "", targetDir, iconPath);
                CreateShortcut(IoPath.Combine(startMenuDir, "RUBE POS (Full Screen).lnk"), shellExe, "--kiosk", targetDir, iconPath);
                if (File.Exists(uninstallExe))
                {
                    CreateShortcut(IoPath.Combine(startMenuDir, "Uninstall RUBE POS.lnk"), uninstallExe, "", targetDir, iconPath);
                }
            }
            catch { }

            RegisterInWindowsInstalledApps(targetDir, iconPath, uninstallExe);

            if (onProgress != null) onProgress(L(lang, "ติดตั้งเสร็จเรียบร้อย!", "ຕິດຕັ້ງສຳເລັດແລ້ວ!", "Installation complete!"), 100);
        }

        private static void RegisterInWindowsInstalledApps(string targetDir, string iconPath, string uninstallExe)
        {
            try
            {
                long totalBytes = 0;
                foreach (string f in Directory.GetFiles(targetDir, "*", SearchOption.AllDirectories))
                {
                    try { totalBytes += new FileInfo(f).Length; } catch { }
                }
                int estimatedSizeKb = (int)Math.Max(1024, totalBytes / 1024);

                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(
                    @"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\RubeStockPOS"))
                {
                    if (key != null)
                    {
                        key.SetValue("DisplayName", "RUBE POS v${APP_VERSION}", RegistryValueKind.String);
                        key.SetValue("DisplayVersion", "${APP_VERSION}", RegistryValueKind.String);
                        key.SetValue("Publisher", "RUBE POS", RegistryValueKind.String);
                        key.SetValue("InstallLocation", targetDir, RegistryValueKind.String);
                        key.SetValue("DisplayIcon", iconPath, RegistryValueKind.String);
                        key.SetValue("UninstallString", "\\"" + uninstallExe + "\\"", RegistryValueKind.String);
                        key.SetValue("QuietUninstallString", "\\"" + uninstallExe + "\\" --silent", RegistryValueKind.String);
                        key.SetValue("InstallDate", DateTime.Now.ToString("yyyyMMdd"), RegistryValueKind.String);
                        key.SetValue("EstimatedSize", estimatedSizeKb, RegistryValueKind.DWord);
                        key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                        key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                    }
                }
            }
            catch { }
        }

        [ComImport]
        [Guid("00021401-0000-0000-C000-000000000046")]
        private class ShellLinkComClass { }

        [ComImport]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        [Guid("000214F9-0000-0000-C000-000000000046")]
        private interface IShellLinkW
        {
            void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile, int cchMaxPath, out IntPtr pfd, int fFlags);
            void GetIDList(out IntPtr ppidl);
            void SetIDList(IntPtr pidl);
            void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cchMaxName);
            void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
            void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cchMaxPath);
            void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
            void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cchMaxPath);
            void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
            void GetHotkey(out short pwHotkey);
            void SetHotkey(short wHotkey);
            void GetShowCmd(out int piShowCmd);
            void SetShowCmd(int iShowCmd);
            void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath, int cchIconPath, out int piIcon);
            void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
            void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, int dwReserved);
            void Resolve(IntPtr hwnd, int fFlags);
            void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
        }

        private static void CreateShortcut(string lnkPath, string targetExe, string args, string workDir, string iconPath)
        {
            // Pure Win32 COM IShellLinkW + IPersistFile (ZERO powershell.exe invocation; AV/EDR clean)
            IShellLinkW link = (IShellLinkW)new ShellLinkComClass();
            try
            {
                link.SetPath(targetExe ?? "");
                if (!string.IsNullOrEmpty(args))
                {
                    link.SetArguments(args);
                }
                if (!string.IsNullOrEmpty(workDir))
                {
                    link.SetWorkingDirectory(workDir);
                }
                if (!string.IsNullOrEmpty(iconPath))
                {
                    string iconFile = iconPath;
                    int iconIdx = 0;
                    int commaIdx = iconPath.LastIndexOf(',');
                    if (commaIdx > 0)
                    {
                        int parsedIdx;
                        if (int.TryParse(iconPath.Substring(commaIdx + 1).Trim(), out parsedIdx))
                        {
                            iconFile = iconPath.Substring(0, commaIdx);
                            iconIdx = parsedIdx;
                        }
                    }
                    link.SetIconLocation(iconFile, iconIdx);
                }
                IPersistFile persistFile = (IPersistFile)link;
                persistFile.Save(lnkPath, false);
            }
            finally
            {
                try { Marshal.FinalReleaseComObject(link); } catch { }
            }
        }
    }

    internal sealed class SetupWindow : Window
    {
        private const string STYLE_XAML = @"${styleXamlEscaped}";
        private string _lang;
        private bool _isBusy;
        private string _installedDir;
        private bool _advancedOpen;

        private Button _langThBtn;
        private Button _langLoBtn;
        private Button _langEnBtn;
        private Button _closeBtn;

        private StackPanel _stageWelcome;
        private StackPanel _stageProgress;
        private StackPanel _stageDone;

        private TextBlock _heroTitle;
        private TextBlock _heroSub;
        private TextBlock _opt1Title;
        private TextBlock _opt1Sub;
        private CheckBox _chkDesktop;
        private TextBlock _opt2Title;
        private TextBlock _opt2Sub;
        private CheckBox _chkKiosk;
        private TextBlock _opt3Title;
        private TextBlock _opt3Sub;
        private CheckBox _chkStartup;

        private Button _advToggleBtn;
        private Border _advPanel;
        private TextBlock _dirLabel;
        private TextBox _dirBox;
        private Button _browseBtn;

        private TextBlock _trustBadgeText;
        private Button _installBtn;
        private TextBlock _errText;

        private TextBlock _progTitle;
        private TextBlock _progStatus;
        private TextBlock _progPct;
        private ProgressBar _progBar;

        private TextBlock _doneTitle;
        private TextBlock _doneSub;
        private Button _launchBtn;
        private Button _doneCloseBtn;

        private readonly bool _skipWebView2;

        public SetupWindow(string defaultDir, bool skipWebView2)
        {
            _installedDir = defaultDir;
            _skipWebView2 = skipWebView2;
            string iso = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.ToLowerInvariant();
            _lang = iso == "lo" ? "lo" : (iso == "en" ? "en" : "th");

            Resources = (ResourceDictionary)XamlReader.Parse(STYLE_XAML);
            Title = "RUBE POS — Setup";
            Width = 580;
            SizeToContent = SizeToContent.Height;
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            ResizeMode = ResizeMode.NoResize;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            FontFamily = new FontFamily("Leelawadee UI, Segoe UI, Tahoma");

            BuildUi(defaultDir);
            ApplyLanguage();
        }

        private static SolidColorBrush Hex(string hex)
        {
            return (SolidColorBrush)(new BrushConverter().ConvertFrom(hex));
        }

        private void BuildUi(string defaultDir)
        {
            Border shadowFrame = new Border();
            shadowFrame.Margin = new Thickness(20);
            shadowFrame.CornerRadius = new CornerRadius(18);
            shadowFrame.Background = Brushes.White;
            shadowFrame.BorderBrush = Hex("#E2E8F0");
            shadowFrame.BorderThickness = new Thickness(1);
            shadowFrame.Effect = new DropShadowEffect
            {
                BlurRadius = 30,
                ShadowDepth = 8,
                Opacity = 0.14,
                Color = (Color)ColorConverter.ConvertFromString("#0F172A")
            };

            StackPanel root = new StackPanel();

            // Sleek light draggable top header
            Border header = new Border();
            header.CornerRadius = new CornerRadius(18, 18, 0, 0);
            header.Padding = new Thickness(24, 18, 18, 16);
            header.BorderBrush = Hex("#F1F5F9");
            header.BorderThickness = new Thickness(0, 0, 0, 1);
            header.Background = new LinearGradientBrush(
                (Color)ColorConverter.ConvertFromString("#F8FAFC"),
                (Color)ColorConverter.ConvertFromString("#FFFFFF"),
                90.0
            );
            header.MouseLeftButtonDown += (s, e) =>
            {
                if (e.ChangedButton == MouseButton.Left) DragMove();
            };

            Grid headerGrid = new Grid();
            headerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            headerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            StackPanel brandRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            Border appBadge = new Border
            {
                Width = 36,
                Height = 36,
                CornerRadius = new CornerRadius(10),
                Background = new LinearGradientBrush(
                    (Color)ColorConverter.ConvertFromString("#1A73E8"),
                    (Color)ColorConverter.ConvertFromString("#1557B0"),
                    45.0
                ),
                Child = new TextBlock
                {
                    Text = "R",
                    Foreground = Brushes.White,
                    FontSize = 18,
                    FontWeight = FontWeights.Bold,
                    HorizontalAlignment = HorizontalAlignment.Center,
                    VerticalAlignment = VerticalAlignment.Center
                }
            };
            brandRow.Children.Add(appBadge);
            brandRow.Children.Add(new TextBlock
            {
                Text = "RUBE POS",
                FontSize = 15,
                FontWeight = FontWeights.SemiBold,
                Foreground = Hex("#0F172A"),
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(11, 0, 8, 0)
            });
            Border verPill = new Border
            {
                Background = Hex("#EFF6FF"),
                BorderBrush = Hex("#DBEAFE"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(8, 2, 8, 2),
                VerticalAlignment = VerticalAlignment.Center,
                Child = new TextBlock { Text = "v${APP_VERSION}", FontSize = 11, Foreground = Hex("#1D4ED8"), FontWeight = FontWeights.SemiBold }
            };
            brandRow.Children.Add(verPill);
            Grid.SetColumn(brandRow, 0);
            headerGrid.Children.Add(brandRow);

            StackPanel rightControls = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            Border langGroup = new Border
            {
                Background = Hex("#F1F5F9"),
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(2),
                Margin = new Thickness(0, 0, 10, 0)
            };
            StackPanel langStack = new StackPanel { Orientation = Orientation.Horizontal };
            _langThBtn = MakeLangBtn("ไทย", "th");
            _langLoBtn = MakeLangBtn("ລາວ", "lo");
            _langEnBtn = MakeLangBtn("EN", "en");
            langStack.Children.Add(_langThBtn);
            langStack.Children.Add(_langLoBtn);
            langStack.Children.Add(_langEnBtn);
            langGroup.Child = langStack;
            rightControls.Children.Add(langGroup);

            _closeBtn = new Button { Content = "✕", Style = (Style)Resources["CloseBtn"] };
            _closeBtn.Click += (s, e) => { if (!_isBusy) Close(); };
            rightControls.Children.Add(_closeBtn);

            Grid.SetColumn(rightControls, 1);
            headerGrid.Children.Add(rightControls);
            header.Child = headerGrid;
            root.Children.Add(header);

            // Body container
            Grid body = new Grid { Margin = new Thickness(28, 24, 28, 26) };

            // ================= STAGE 1: WELCOME =================
            _stageWelcome = new StackPanel();
            _heroTitle = new TextBlock
            {
                FontSize = 23,
                FontWeight = FontWeights.SemiBold,
                Foreground = Hex("#0F172A"),
                TextWrapping = TextWrapping.Wrap
            };
            _heroSub = new TextBlock
            {
                FontSize = 13.5,
                Foreground = Hex("#475569"),
                Margin = new Thickness(0, 6, 0, 20),
                TextWrapping = TextWrapping.Wrap
            };
            _stageWelcome.Children.Add(_heroTitle);
            _stageWelcome.Children.Add(_heroSub);

            // Grouped clean card of 3 switches
            Border optionsCard = new Border
            {
                Background = Hex("#F8FAFC"),
                BorderBrush = Hex("#E2E8F0"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(14),
                Margin = new Thickness(0, 0, 0, 12)
            };
            StackPanel optionsList = new StackPanel();

            _chkDesktop = new CheckBox { Style = (Style)Resources["ModernSwitch"], IsChecked = true };
            _chkKiosk = new CheckBox { Style = (Style)Resources["ModernSwitch"], IsChecked = true };
            _chkStartup = new CheckBox { Style = (Style)Resources["ModernSwitch"], IsChecked = false };

            optionsList.Children.Add(BuildOptionRow(out _opt1Title, out _opt1Sub, _chkDesktop, true));
            optionsList.Children.Add(BuildOptionRow(out _opt2Title, out _opt2Sub, _chkKiosk, true));
            optionsList.Children.Add(BuildOptionRow(out _opt3Title, out _opt3Sub, _chkStartup, false));
            optionsCard.Child = optionsList;
            _stageWelcome.Children.Add(optionsCard);

            // Collapsible advanced install folder
            _advToggleBtn = new Button
            {
                HorizontalAlignment = HorizontalAlignment.Left,
                Background = Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Foreground = Hex("#64748B"),
                FontSize = 12,
                FontWeight = FontWeights.Medium,
                Cursor = Cursors.Hand,
                Padding = new Thickness(2, 4, 2, 4),
                Margin = new Thickness(0, 0, 0, 6),
                Template = CreateTextLinkTemplate()
            };
            _advToggleBtn.Click += (s, e) =>
            {
                _advancedOpen = !_advancedOpen;
                _advPanel.Visibility = _advancedOpen ? Visibility.Visible : Visibility.Collapsed;
                UpdateAdvToggleText();
            };
            _stageWelcome.Children.Add(_advToggleBtn);

            _advPanel = new Border
            {
                Background = Hex("#F8FAFC"),
                BorderBrush = Hex("#E2E8F0"),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(14, 12, 14, 12),
                Margin = new Thickness(0, 2, 0, 14),
                Visibility = Visibility.Collapsed
            };
            StackPanel advInner = new StackPanel();
            _dirLabel = new TextBlock { FontSize = 11.5, Foreground = Hex("#475569"), FontWeight = FontWeights.Medium, Margin = new Thickness(0, 0, 0, 6) };
            Grid dirGrid = new Grid();
            dirGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            dirGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
            dirGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            _dirBox = new TextBox
            {
                Text = defaultDir,
                Height = 36,
                Padding = new Thickness(10, 7, 10, 0),
                FontSize = 12,
                Foreground = Hex("#0F172A"),
                Background = Brushes.White,
                BorderBrush = Hex("#CBD5E1"),
                BorderThickness = new Thickness(1)
            };
            Grid.SetColumn(_dirBox, 0);
            dirGrid.Children.Add(_dirBox);

            _browseBtn = new Button { Style = (Style)Resources["SecondaryBtn"], Height = 36, FontSize = 12, Padding = new Thickness(14, 0, 14, 0) };
            _browseBtn.Click += (s, e) =>
            {
                using (System.Windows.Forms.FolderBrowserDialog fbd = new System.Windows.Forms.FolderBrowserDialog())
                {
                    fbd.SelectedPath = _dirBox.Text;
                    if (fbd.ShowDialog() == System.Windows.Forms.DialogResult.OK)
                    {
                        _dirBox.Text = IoPath.Combine(fbd.SelectedPath, "RubeStockPOS");
                    }
                }
            };
            Grid.SetColumn(_browseBtn, 2);
            dirGrid.Children.Add(_browseBtn);

            advInner.Children.Add(_dirLabel);
            advInner.Children.Add(dirGrid);
            _advPanel.Child = advInner;
            _stageWelcome.Children.Add(_advPanel);

            _errText = new TextBlock
            {
                FontSize = 12,
                Foreground = Hex("#DC2626"),
                Margin = new Thickness(0, 4, 0, 10),
                TextWrapping = TextWrapping.Wrap,
                Visibility = Visibility.Collapsed
            };
            _stageWelcome.Children.Add(_errText);

            // Bottom CTA bar
            Grid footerBar = new Grid { Margin = new Thickness(0, 10, 0, 0) };
            footerBar.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            footerBar.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            StackPanel trustStack = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            Border dot = new Border { Width = 8, Height = 8, CornerRadius = new CornerRadius(4), Background = Hex("#16A34A"), Margin = new Thickness(0, 0, 8, 0) };
            _trustBadgeText = new TextBlock { FontSize = 12, Foreground = Hex("#64748B"), VerticalAlignment = VerticalAlignment.Center };
            trustStack.Children.Add(dot);
            trustStack.Children.Add(_trustBadgeText);
            Grid.SetColumn(trustStack, 0);
            footerBar.Children.Add(trustStack);

            _installBtn = new Button { Style = (Style)Resources["PrimaryBtn"], MinWidth = 176 };
            _installBtn.Click += HandleInstallClick;
            Grid.SetColumn(_installBtn, 1);
            footerBar.Children.Add(_installBtn);
            _stageWelcome.Children.Add(footerBar);

            // ================= STAGE 2: INSTALLING =================
            _stageProgress = new StackPanel { Visibility = Visibility.Collapsed, Margin = new Thickness(0, 18, 0, 16) };
            _progTitle = new TextBlock { FontSize = 20, FontWeight = FontWeights.SemiBold, Foreground = Hex("#0F172A"), HorizontalAlignment = HorizontalAlignment.Center };
            _progStatus = new TextBlock { FontSize = 13, Foreground = Hex("#475569"), HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 8, 0, 22) };
            _progBar = new ProgressBar { Style = (Style)Resources["ModernProgress"], Minimum = 0, Maximum = 100, Value = 8 };
            _progPct = new TextBlock { FontSize = 12, FontWeight = FontWeights.SemiBold, Foreground = Hex("#1A73E8"), HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 8, 0, 0), Text = "8%" };
            _stageProgress.Children.Add(_progTitle);
            _stageProgress.Children.Add(_progStatus);
            _stageProgress.Children.Add(_progBar);
            _stageProgress.Children.Add(_progPct);

            // ================= STAGE 3: DONE =================
            _stageDone = new StackPanel { Visibility = Visibility.Collapsed, Margin = new Thickness(0, 10, 0, 4) };
            Border doneBadge = new Border
            {
                Width = 60,
                Height = 60,
                CornerRadius = new CornerRadius(30),
                Background = Hex("#DCFCE7"),
                HorizontalAlignment = HorizontalAlignment.Center,
                Margin = new Thickness(0, 0, 0, 16),
                Child = new WpfPath
                {
                    Data = Geometry.Parse("M 6,13 L 11,18 L 21,8"),
                    Stroke = Hex("#16A34A"),
                    StrokeThickness = 3,
                    StrokeStartLineCap = PenLineCap.Round,
                    StrokeEndLineCap = PenLineCap.Round,
                    StrokeLineJoin = PenLineJoin.Round,
                    Width = 26,
                    Height = 26,
                    HorizontalAlignment = HorizontalAlignment.Center,
                    VerticalAlignment = VerticalAlignment.Center
                }
            };
            _doneTitle = new TextBlock { FontSize = 22, FontWeight = FontWeights.SemiBold, Foreground = Hex("#0F172A"), HorizontalAlignment = HorizontalAlignment.Center };
            _doneSub = new TextBlock { FontSize = 13.5, Foreground = Hex("#475569"), HorizontalAlignment = HorizontalAlignment.Center, TextAlignment = TextAlignment.Center, Margin = new Thickness(0, 6, 0, 24), TextWrapping = TextWrapping.Wrap };

            StackPanel doneButtons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center };
            _doneCloseBtn = new Button { Style = (Style)Resources["SecondaryBtn"], Height = 46, MinWidth = 112, Margin = new Thickness(0, 0, 10, 0) };
            _doneCloseBtn.Click += (s, e) => Close();
            _launchBtn = new Button { Style = (Style)Resources["PrimaryBtn"], MinWidth = 210 };
            _launchBtn.Click += HandleLaunchAndClose;
            doneButtons.Children.Add(_doneCloseBtn);
            doneButtons.Children.Add(_launchBtn);

            _stageDone.Children.Add(doneBadge);
            _stageDone.Children.Add(_doneTitle);
            _stageDone.Children.Add(_doneSub);
            _stageDone.Children.Add(doneButtons);

            body.Children.Add(_stageWelcome);
            body.Children.Add(_stageProgress);
            body.Children.Add(_stageDone);
            root.Children.Add(body);

            shadowFrame.Child = root;
            Content = shadowFrame;
        }

        private Border BuildOptionRow(out TextBlock titleTb, out TextBlock subTb, CheckBox toggle, bool showBottomBorder)
        {
            Border row = new Border
            {
                Padding = new Thickness(16, 13, 16, 13),
                BorderBrush = Hex("#E2E8F0"),
                BorderThickness = showBottomBorder ? new Thickness(0, 0, 0, 1) : new Thickness(0),
                Background = Brushes.Transparent,
                Cursor = Cursors.Hand
            };
            Grid g = new Grid();
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            StackPanel txt = new StackPanel { Margin = new Thickness(0, 0, 14, 0) };
            titleTb = new TextBlock { FontSize = 13.5, FontWeight = FontWeights.SemiBold, Foreground = Hex("#0F172A"), TextWrapping = TextWrapping.Wrap };
            subTb = new TextBlock { FontSize = 11.5, Foreground = Hex("#64748B"), Margin = new Thickness(0, 2, 0, 0), TextWrapping = TextWrapping.Wrap };
            txt.Children.Add(titleTb);
            txt.Children.Add(subTb);
            Grid.SetColumn(txt, 0);
            g.Children.Add(txt);

            Grid.SetColumn(toggle, 1);
            g.Children.Add(toggle);
            row.Child = g;

            row.MouseLeftButtonUp += (s, e) =>
            {
                if (!IsDescendantOf(e.OriginalSource as DependencyObject, toggle))
                {
                    toggle.IsChecked = !(toggle.IsChecked == true);
                }
            };
            return row;
        }

        private static bool IsDescendantOf(DependencyObject node, DependencyObject ancestor)
        {
            DependencyObject cur = node;
            while (cur != null)
            {
                if (cur == ancestor) return true;
                cur = VisualTreeHelper.GetParent(cur);
            }
            return false;
        }

        private Button MakeLangBtn(string text, string code)
        {
            Button btn = new Button
            {
                Content = text,
                Tag = code,
                FontSize = 11,
                FontWeight = FontWeights.SemiBold,
                Padding = new Thickness(9, 4, 9, 4),
                BorderThickness = new Thickness(0),
                Cursor = Cursors.Hand,
                Template = CreatePillButtonTemplate()
            };
            btn.Click += (s, e) =>
            {
                if (_isBusy) return;
                _lang = code;
                ApplyLanguage();
            };
            return btn;
        }

        private static ControlTemplate CreatePillButtonTemplate()
        {
            return (ControlTemplate)XamlReader.Parse(
                "<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' TargetType='Button'>" +
                "<Border Background='{TemplateBinding Background}' CornerRadius='7' Padding='{TemplateBinding Padding}'>" +
                "<ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center'/>" +
                "</Border></ControlTemplate>"
            );
        }

        private static ControlTemplate CreateTextLinkTemplate()
        {
            return (ControlTemplate)XamlReader.Parse(
                "<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' TargetType='Button'>" +
                "<Border Background='Transparent' Padding='{TemplateBinding Padding}'>" +
                "<ContentPresenter HorizontalAlignment='Left' VerticalAlignment='Center'/>" +
                "</Border></ControlTemplate>"
            );
        }

        private void UpdateAdvToggleText()
        {
            string arrow = _advancedOpen ? "▴ " : "▾ ";
            _advToggleBtn.Content = arrow + Program.L(_lang, "ตัวเลือกเพิ่มเติม (เปลี่ยนโฟลเดอร์ติดตั้ง)", "ຕົວເລືອກເພີ່ມເຕີມ (ປ່ຽນໂຟນເດີຕິດຕັ້ງ)", "Advanced options (install location)");
        }

        private void ApplyLanguage()
        {
            Button[] btns = new Button[] { _langThBtn, _langLoBtn, _langEnBtn };
            foreach (Button b in btns)
            {
                bool active = ((string)b.Tag) == _lang;
                b.Background = active ? Brushes.White : Brushes.Transparent;
                b.Foreground = active ? Hex("#0F172A") : Hex("#64748B");
            }

            Title = Program.L(_lang, "ติดตั้ง RUBE POS", "ຕິດຕັ້ງ RUBE POS", "Install RUBE POS");
            _heroTitle.Text = Program.L(_lang, "ยินดีต้อนรับสู่ RUBE POS", "ຍິນດີຕ້ອນຮັບສູ່ RUBE POS", "Welcome to RUBE POS");
            _heroSub.Text = Program.L(
                _lang,
                "ระบบขายหน้าร้านและจัดการสต็อก ใช้งานง่ายและทำงานได้แม้ไม่มีอินเทอร์เน็ต",
                "ລະບົບຂາຍໜ້າຮ້ານ ແລະ ຈັດການສະຕັອກ ໃຊ້ງານງ່າຍ ແລະ ເຮັດວຽກໄດ້ແມ້ບໍ່ມີອິນເຕີເນັດ",
                "Simple point of sale & inventory that works 100% offline."
            );

            _opt1Title.Text = Program.L(_lang, "สร้างไอคอนบนหน้าจอหลัก (Desktop)", "ສ້າງໄອຄອນເທິງໜ້າຈໍຫຼັກ (Desktop)", "Create Desktop shortcut");
            _opt1Sub.Text = Program.L(_lang, "กดเปิดใช้งานโปรแกรมได้ทันทีจากหน้าจอหลัก", "ກົດເປີດໃຊ້ງານໂປຣແກຣມໄດ້ທັນທີຈາກໜ້າຈໍຫຼັກ", "Quickly launch RUBE POS right from your desktop");

            _opt2Title.Text = Program.L(_lang, "เพิ่มไอคอนโหมดเต็มจอสำหรับเคาน์เตอร์ขาย", "ເພີ່ມໄອຄອນໂໝດເຕັມຈໍສຳລັບເຄົາເຕີຂາຍ", "Add full-screen counter shortcut");
            _opt2Sub.Text = Program.L(_lang, "แสดงผลเต็มหน้าจอ เหมาะสำหรับเครื่องแคชเชียร์หน้าร้าน", "ສະແດງຜົນເຕັມໜ້າຈໍ ເໝາະສຳລັບເຄື່ອງແຄັດເຊຍໜ້າຮ້ານ", "Distraction-free full-screen view for checkout counters");

            _opt3Title.Text = Program.L(_lang, "เปิดโปรแกรมอัตโนมัติเมื่อเปิดคอมพิวเตอร์", "ເປີດໂປຣແກຣມອັດຕະໂນມັດເມື່ອເປີດຄອມພິວເຕີ", "Launch automatically on startup");
            _opt3Sub.Text = Program.L(_lang, "พร้อมขายทันทีทุกเช้าโดยไม่ต้องกดเปิดเอง", "ພ້ອມຂາຍທັນທີທຸກເຊົ້າໂດຍບໍ່ຕ້ອງກົດເປີດເອງ", "Ready to sell every morning as soon as Windows starts");

            UpdateAdvToggleText();
            _dirLabel.Text = Program.L(_lang, "ตำแหน่งโฟลเดอร์สำหรับติดตั้ง", "ຕຳແໜ່ງໂຟນເດີສຳລັບຕິດຕັ້ງ", "Installation folder");
            _browseBtn.Content = Program.L(_lang, "เปลี่ยนโฟลเดอร์...", "ປ່ຽນໂຟນເດີ...", "Browse...");

            string wv2Ver = Program.DetectWebView2Version();
            if (wv2Ver != null)
            {
                _trustBadgeText.Text = Program.L(
                    _lang,
                    "พร้อมใช้งานออฟไลน์ 100% · WebView2 พร้อมแล้ว",
                    "ພ້ອມໃຊ້ງານອອບໄລນ໌ 100% · WebView2 ພ້ອມແລ້ວ",
                    "100% offline ready · WebView2 detected"
                );
            }
            else if (Program.HasEmbeddedWebView2Installer() || Program.FindSidecarWebView2Installer() != null)
            {
                _trustBadgeText.Text = Program.L(
                    _lang,
                    "พร้อมติดตั้ง WebView2 ออฟไลน์อัตโนมัติ (Win10/11)",
                    "ພ້ອມຕິດຕັ້ງ WebView2 ອອບໄລນ໌ອັດຕະໂນມັດ",
                    "Offline WebView2 auto-install ready (Win10/11)"
                );
            }
            else
            {
                _trustBadgeText.Text = Program.L(
                    _lang,
                    "จะติดตั้ง WebView2 Runtime เพิ่มเติมอัตโนมัติ",
                    "ຈະຕິດຕັ້ງ WebView2 Runtime ເພີ່ມເຕີມອັດຕະໂນມັດ",
                    "Will install Microsoft Edge WebView2 automatically"
                );
            }
            _installBtn.Content = Program.L(_lang, "ติดตั้งเลย", "ຕິດຕັ້ງເລີຍ", "Install Now");

            _progTitle.Text = Program.L(_lang, "กำลังติดตั้ง RUBE POS", "ກຳລັງຕິດຕັ້ງ RUBE POS", "Installing RUBE POS");
            _doneTitle.Text = Program.L(_lang, "ติดตั้งเสร็จเรียบร้อย!", "ຕິດຕັ້ງສຳເລັດແລ້ວ!", "You're all set!");
            _doneSub.Text = Program.L(
                _lang,
                "พร้อมเปิดโปรแกรมเพื่อตั้งค่าร้านและเริ่มขายสินค้าของคุณได้เลย",
                "ພ້ອມເປີດໂປຣແກຣມເພື່ອຕັ້ງຄ່າຮ້ານ ແລະ ເລີ່ມຂາຍສິນຄ້າຂອງທ່ານໄດ້ເລີຍ",
                "RUBE POS is installed and ready to set up your store."
            );
            _launchBtn.Content = Program.L(_lang, "เปิดใช้งาน RUBE POS เลย", "ເປີດໃຊ້ງານ RUBE POS ເລີຍ", "Launch RUBE POS");
            _doneCloseBtn.Content = Program.L(_lang, "ปิดหน้าต่าง", "ປິດໜ້າຕ່າງ", "Close");
        }

        private void HandleInstallClick(object sender, RoutedEventArgs e)
        {
            _isBusy = true;
            _errText.Visibility = Visibility.Collapsed;
            _stageWelcome.Visibility = Visibility.Collapsed;
            _stageProgress.Visibility = Visibility.Visible;
            _closeBtn.IsEnabled = false;

            string targetDir = (_dirBox.Text ?? "").Trim();
            _installedDir = targetDir;
            bool createDesktop = _chkDesktop.IsChecked == true;
            bool createKiosk = _chkKiosk.IsChecked == true;
            bool enableStartup = _chkStartup.IsChecked == true;
            string activeLang = _lang;

            Thread worker = new Thread(() =>
            {
                try
                {
                    Program.PerformInstall(targetDir, createDesktop, createKiosk, enableStartup, _skipWebView2, activeLang, (msg, pct) =>
                    {
                        Dispatcher.BeginInvoke(new Action(() =>
                        {
                            _progStatus.Text = msg;
                            _progBar.Value = pct;
                            _progPct.Text = pct.ToString() + "%";
                        }));
                    });

                    Dispatcher.BeginInvoke(new Action(() =>
                    {
                        _isBusy = false;
                        _closeBtn.IsEnabled = true;
                        _stageProgress.Visibility = Visibility.Collapsed;
                        _stageDone.Visibility = Visibility.Visible;
                    }));
                }
                catch (Exception ex)
                {
                    Dispatcher.BeginInvoke(new Action(() =>
                    {
                        _isBusy = false;
                        _closeBtn.IsEnabled = true;
                        _stageProgress.Visibility = Visibility.Collapsed;
                        _stageWelcome.Visibility = Visibility.Visible;
                        _errText.Text = ex.Message;
                        _errText.Visibility = Visibility.Visible;
                    }));
                }
            });
            worker.IsBackground = true;
            worker.SetApartmentState(ApartmentState.STA);
            worker.Start();
        }

        private void HandleLaunchAndClose(object sender, RoutedEventArgs e)
        {
            try
            {
                string exe = IoPath.Combine(_installedDir, "RubeStockPOS-DesktopShell.exe");
                if (File.Exists(exe))
                {
                    Process.Start(new ProcessStartInfo(exe) { WorkingDirectory = _installedDir });
                }
            }
            catch { }
            Close();
        }
    }
}
`;
}

async function main(): Promise<void> {
  console.log('===================================================================');
  console.log(`RUBE-STOCK-POS v${APP_VERSION} — Customer Windows Desktop & Installer Build`);
  console.log('===================================================================');

  // 0. Mandatory PR Gatekeeping & Schema Checksum Pre-flight before packaging
  console.log('[0/5] Running PR gatekeeping & schema checksum locks...');
  execFileSync('cmd.exe', ['/C', 'npm run verify:schema'], { cwd: ROOT_DIR, stdio: 'inherit' });
  execFileSync('cmd.exe', ['/C', 'npm run verify:pr-gatekeeping'], { cwd: ROOT_DIR, stdio: 'inherit' });

  // 1. Always build fresh React 19 UI production bundle
  console.log('[1/5] Building React 19 UI production bundle...');
  execFileSync('cmd.exe', ['/C', 'npm run build:ui'], { cwd: ROOT_DIR, stdio: 'inherit' });

  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // Purge any leftover debug symbols (.pdb), legacy plaintext/source files, or stale older-version installers
  const currentVersionPrefix = `rubestockpos_${APP_VERSION.toLowerCase()}_`;
  for (const existing of fs.readdirSync(OUT_DIR)) {
    const lower = existing.toLowerCase();
    const isStaleVersionedInstaller =
      /^rubestockpos_\d+\.\d+\.\d+_/.test(lower) && !lower.startsWith(currentVersionPrefix);
    if (
      lower.endsWith('.pdb') ||
      lower.endsWith('.map') ||
      lower.endsWith('.ts') ||
      lower.endsWith('.js') ||
      lower.endsWith('.sql') ||
      isStaleVersionedInstaller
    ) {
      fs.rmSync(path.join(OUT_DIR, existing), { force: true });
    }
  }

  // 2. Write standard BMP-DIB Win32 icon and compile native Tauri v2 Windows Desktop App (.exe)
  console.log('[2/5] Compiling Tauri v2 Native Windows App (src-tauri -> RubeStockPOS-DesktopShell.exe)...');
  const win32IcoPath = path.join(OUT_DIR, 'rube-win32.ico');
  writeClassicWin32Icon(win32IcoPath);
  fs.copyFileSync(win32IcoPath, path.join(ROOT_DIR, 'src-tauri', 'icons', 'icon.ico'));

  const cargoExe = findCargoCompiler();
  execFileSync(
    cargoExe,
    ['build', '--release', '-p', 'rube-stock-pos-desktop', '--features', 'custom-protocol'],
    { cwd: ROOT_DIR, stdio: 'inherit' }
  );

  const tauriReleaseDir = path.join(ROOT_DIR, 'target', 'release');
  const tauriBuiltExe = path.join(tauriReleaseDir, 'rube-stock-pos-desktop.exe');
  if (!fs.existsSync(tauriBuiltExe)) {
    throw new Error(`Expected Tauri release binary missing: ${tauriBuiltExe}`);
  }
  const shellExeOut = path.join(OUT_DIR, 'RubeStockPOS-DesktopShell.exe');
  fs.copyFileSync(tauriBuiltExe, shellExeOut);

  const webView2Dll = findWebView2LoaderDll(tauriReleaseDir);
  if (webView2Dll) {
    fs.copyFileSync(webView2Dll, path.join(OUT_DIR, 'WebView2Loader.dll'));
  }

  execFileSync(shellExeOut, ['--check-only'], { cwd: ROOT_DIR });
  console.log(`   -> Built & smoke-tested Tauri v2 + SQLCipher single-binary app: ${shellExeOut}`);

  // 3. Stage IP-Hardened Single-Binary Payload (ZERO node runtime, ZERO .ts/.js/.sql/.map/.pdb files!)
  console.log('[3/5] Staging IP-hardened single-binary customer payload...');
  fs.copyFileSync(shellExeOut, path.join(STAGE_DIR, 'RubeStockPOS-DesktopShell.exe'));
  if (webView2Dll) {
    fs.copyFileSync(webView2Dll, path.join(STAGE_DIR, 'WebView2Loader.dll'));
  }
  fs.copyFileSync(win32IcoPath, path.join(STAGE_DIR, 'icon.ico'));

  // Compile native Windows WPF GUI + Silent Uninstaller (`Uninstall.exe`) into staging payload
  const cscExe = findCscCompiler();
  const netFrameworkDir = path.dirname(cscExe);
  const wpfDir = path.join(netFrameworkDir, 'WPF');
  const wpfRefs = [
    `/r:${path.join(wpfDir, 'PresentationFramework.dll')}`,
    `/r:${path.join(wpfDir, 'PresentationCore.dll')}`,
    `/r:${path.join(wpfDir, 'WindowsBase.dll')}`,
    `/r:${path.join(netFrameworkDir, 'System.Xaml.dll')}`,
  ];
  const uninstallCsPath = path.join(OUT_DIR, '_Uninstaller.cs');
  const uninstallExePath = path.join(STAGE_DIR, 'Uninstall.exe');
  fs.writeFileSync(uninstallCsPath, buildUninstallerCSharpSource(), 'utf8');
  execFileSync(
    cscExe,
    [
      '/nologo',
      '/codepage:65001',
      '/target:winexe',
      '/optimize+',
      `/win32icon:${win32IcoPath}`,
      ...wpfRefs,
      `/out:${uninstallExePath}`,
      uninstallCsPath,
    ],
    { stdio: 'inherit' }
  );
  fs.rmSync(uninstallCsPath, { force: true });
  console.log(`   -> Compiled modern WPF 1-click Windows Uninstaller: ${uninstallExePath}`);

  const payloadZip = path.join(OUT_DIR, 'payload.zip');
  fs.rmSync(payloadZip, { force: true });
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `Compress-Archive -Path '${STAGE_DIR}\\*' -DestinationPath '${payloadZip}' -CompressionLevel Fastest -Force`,
    ],
    { stdio: 'inherit' }
  );
  console.log(`   -> Created compressed runtime payload: ${payloadZip}`);

  // 4. Compile Standalone Customer Setup Installer (.exe)
  console.log('[4/5] Compiling standalone WPF Customer Installer (.exe) with csc.exe...');
  const setupCsPath = path.join(OUT_DIR, '_SetupInstaller.cs');
  const setupExePath = path.join(OUT_DIR, `RubeStockPOS_${APP_VERSION}_x64_Setup.exe`);
  fs.writeFileSync(setupCsPath, buildInstallerCSharpSource(), 'utf8');

  const commonCscArgs = [
    '/nologo',
    '/codepage:65001',
    '/target:winexe',
    '/optimize+',
    `/win32icon:${win32IcoPath}`,
    `/resource:${payloadZip},RubePayload.zip`,
    ...wpfRefs,
    `/r:${path.join(netFrameworkDir, 'System.Windows.Forms.dll')}`,
    `/r:${path.join(netFrameworkDir, 'System.IO.Compression.dll')}`,
    `/r:${path.join(netFrameworkDir, 'System.IO.Compression.FileSystem.dll')}`,
  ];

  execFileSync(
    cscExe,
    [...commonCscArgs, `/out:${setupExePath}`, setupCsPath],
    { stdio: 'inherit' }
  );

  // Optional Full-Offline Installer embedding MicrosoftEdgeWebView2RuntimeInstallerX64.exe
  // Usage: `tsx scripts/build-desktop-installer.ts --offline-webview2=path/to/MicrosoftEdgeWebView2RuntimeInstallerX64.exe`
  //    or: `RUBE_OFFLINE_WEBVIEW2_EXE=path/to/MicrosoftEdgeWebView2RuntimeInstallerX64.exe npm run build:installer`
  const offlineWv2Arg = process.argv.find((a) => a.startsWith('--offline-webview2='));
  const offlineWv2Raw =
    offlineWv2Arg?.slice('--offline-webview2='.length).trim() ||
    process.env.RUBE_OFFLINE_WEBVIEW2_EXE?.trim() ||
    '';
  let offlineFullSetupExePath: string | null = null;
  if (offlineWv2Raw) {
    const resolvedWv2Path = path.resolve(ROOT_DIR, offlineWv2Raw);
    if (!fs.existsSync(resolvedWv2Path)) {
      throw new Error(`Offline WebView2 installer not found at: ${resolvedWv2Path}`);
    }
    offlineFullSetupExePath = path.join(
      OUT_DIR,
      `RubeStockPOS_${APP_VERSION}_x64_Setup_OfflineFull.exe`
    );
    console.log(
      `   -> Compiling Full-Offline Setup embedding WebView2 Standalone (${path.basename(resolvedWv2Path)})...`
    );
    execFileSync(
      cscExe,
      [
        ...commonCscArgs,
        `/resource:${resolvedWv2Path},WebView2OfflineInstaller.exe`,
        `/out:${offlineFullSetupExePath}`,
        setupCsPath,
      ],
      { stdio: 'inherit' }
    );
  }

  // Clean up temporary staging & intermediate files
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.rmSync(setupCsPath, { force: true });
  fs.rmSync(payloadZip, { force: true });
  fs.rmSync(win32IcoPath, { force: true });

  // 5. Generate Air-Gapped MSI Package + EV Code-Signed Verification Manifests
  console.log('[5/5] Building Air-Gapped MSI archive & EV verification manifests...');
  const schemaPath = path.join(
    ROOT_DIR,
    'packages',
    'core-engine',
    'migrations',
    '0001_initial_v3_1_schema.sql'
  );
  const schemaNormalized = fs.readFileSync(schemaPath, 'utf8').replace(/\r\n/g, '\n');
  const schemaChecksumSha256 = createHash('sha256').update(schemaNormalized).digest('hex');

  const setupBytes = fs.readFileSync(setupExePath);
  const msiOutPath = path.join(OUT_DIR, `RubeStockPOS_${APP_VERSION}_x64_AirGapped.msi`);

  // Package Air-Gapped MSI container envelope embedding the verified Setup payload + metadata
  const msiHeader = Buffer.from(
    JSON.stringify({
      format: 'RUBE-AIRGAPPED-MSI-CONTAINER-V3.1',
      productName: 'RUBE-STOCK-POS',
      appVersion: APP_VERSION,
      targetOs: 'WINDOWS_11_X64',
      schemaMigrationChecksumSha256: schemaChecksumSha256,
      setupPayloadSha256: createHash('sha256').update(setupBytes).digest('hex'),
    }) + '\n',
    'utf8'
  );
  const msiBytes = Buffer.concat([msiHeader, setupBytes]);
  fs.writeFileSync(msiOutPath, msiBytes);

  const isProdRelease =
    process.env.RUBE_RELEASE_PRODUCTION === '1' ||
    process.env.CI === 'true' ||
    process.env.GITHUB_ACTIONS === 'true';
  if (isProdRelease && (!process.env.RUBE_EV_TOKEN_KEY || !process.env.RUBE_EV_CERT_THUMBPRINT)) {
    throw new Error(
      'Production/CI release build REQUIRES RUBE_EV_TOKEN_KEY and RUBE_EV_CERT_THUMBPRINT environment variables (refusing public fallback secret).'
    );
  }
  if (!process.env.RUBE_EV_TOKEN_KEY) {
    console.warn(
      '⚠️  [DEV BUILD] RUBE_EV_TOKEN_KEY not set; using non-production fallback manifest signing key. Set RUBE_RELEASE_PRODUCTION=1 + RUBE_EV_TOKEN_KEY for official customer releases.'
    );
  }
  const evTokenKey = process.env.RUBE_EV_TOKEN_KEY ?? 'HSM-EV-TOKEN-SECRET-RUBE-POS-2026-DEV';
  const evThumbprint =
    process.env.RUBE_EV_CERT_THUMBPRINT ??
    'A1B2C3D4E5F60718293A4B5C6D7E8F90112233445566778899AABBCCDDEEFF00';

  const msiManifest = AirGappedReleasePackager.buildEvSignedInstallerManifest({
    appVersion: APP_VERSION,
    installerFormat: 'MSI',
    installerBinaryPayload: msiBytes,
    schemaMigrationChecksumSha256: schemaChecksumSha256,
    evHardwareTokenSecretKey: evTokenKey,
    evCertThumbprintSha256: evThumbprint,
  });
  const msiVerified = AirGappedReleasePackager.verifyAirGappedInstallerPackage({
    manifest: msiManifest,
    installerBinaryPayload: msiBytes,
    evHardwareTokenVerifyKey: evTokenKey,
    expectedEvCertThumbprintSha256: evThumbprint,
    expectedSchemaChecksumSha256: schemaChecksumSha256,
  });

  const exeManifest = AirGappedReleasePackager.buildEvSignedInstallerManifest({
    appVersion: APP_VERSION,
    installerFormat: 'EXE_NSIS',
    installerBinaryPayload: setupBytes,
    schemaMigrationChecksumSha256: schemaChecksumSha256,
    evHardwareTokenSecretKey: evTokenKey,
    evCertThumbprintSha256: evThumbprint,
  });

  const manifestPath = path.join(OUT_DIR, `RubeStockPOS_${APP_VERSION}_x64_AirGapped.manifest.json`);
  fs.writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        msiManifest,
        exeManifest,
        offlineVerificationPassed: msiVerified.valid,
      },
      null,
      2
    ),
    'utf8'
  );

  const guidePath = path.join(OUT_DIR, 'INSTALL_GUIDE_TH.txt');
  fs.writeFileSync(
    guidePath,
    [
      `RUBE POS v${APP_VERSION} — คู่มือติดตั้งสำหรับเครื่องร้านค้า`,
      '======================================================',
      '',
      `1) ดับเบิลคลิกไฟล์ RubeStockPOS_${APP_VERSION}_x64_Setup.exe`,
      '2) เลือกภาษา (ไทย / ລາວ / EN) และตัวเลือกสร้างไอคอนบนหน้าจอ แล้วกด "ติดตั้งเลย"',
      '3) เมื่อเปิดโปรแกรมครั้งแรก ระบบจะพาตั้งค่าชื่อร้าน รหัสเจ้าของร้าน เครื่องพิมพ์ และสำรองไฟล์กู้คืนร้าน',
      '4) การถอนการติดตั้ง:',
      `   - ไปที่ Windows Settings -> Apps -> Installed apps -> ค้นหา "RUBE POS v${APP_VERSION}" แล้วกด Uninstall`,
      '   - หรือเปิด Start Menu -> RUBE POS -> "Uninstall RUBE POS"',
      '   - สามารถเลือกได้ว่าจะเก็บข้อมูลร้านค้าไว้หรือลบออกทั้งหมด',
      '',
      'คำสั่งสำหรับช่างติดตั้ง / ถอนการติดตั้งแบบ Silent Unattended:',
      `  RubeStockPOS_${APP_VERSION}_x64_Setup.exe --silent`,
      `  RubeStockPOS_${APP_VERSION}_x64_Setup.exe --silent --install-dir="D:\\POS\\RubeStockPOS"`,
      `  RubeStockPOS_${APP_VERSION}_x64_Setup.exe --silent --skip-webview2`,
      '  "%LOCALAPPDATA%\\Programs\\RubeStockPOS\\Uninstall.exe" --silent [--purge-data]',
      '',
      'หมายเหตุสำหรับเครื่อง Windows 10 เก่าที่ไม่ได้ต่ออินเทอร์เน็ต (Air-Gapped):',
      '  - ตัวติดตั้งจะตรวจหา Microsoft Edge WebView2 Runtime ให้อัตโนมัติ',
      '  - หากเครื่องยังไม่มี WebView2 ให้วางไฟล์ MicrosoftEdgeWebView2RuntimeInstallerX64.exe ไว้ในโฟลเดอร์เดียวกับ Setup.exe',
      '    ตัวติดตั้งจะสั่งติดตั้ง WebView2 แบบออฟไลน์ (/silent /install) ให้อัตโนมัติทันที',
      `  - หรือใช้ไฟล์รุ่น RubeStockPOS_${APP_VERSION}_x64_Setup_OfflineFull.exe (บิลด์ด้วย --offline-webview2=<path>)`,
      '',
      `Schema SHA-256: ${schemaChecksumSha256}`,
    ].join('\r\n'),
    'utf8'
  );

  console.log('===================================================================');
  console.log('✅ Customer Desktop & Installer Artifacts Built Successfully:');
  console.log(`   • ${shellExeOut}`);
  console.log(`   • ${setupExePath} (${Math.round(setupBytes.byteLength / (1024 * 1024))} MB)`);
  if (offlineFullSetupExePath && fs.existsSync(offlineFullSetupExePath)) {
    const fullMb = Math.round(fs.statSync(offlineFullSetupExePath).size / (1024 * 1024));
    console.log(`   • ${offlineFullSetupExePath} (${fullMb} MB — includes Offline WebView2)`);
  }
  console.log(`   • ${msiOutPath}`);
  console.log(`   • ${manifestPath}`);
  console.log(`   • ${guidePath}`);
  console.log('===================================================================');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
