@echo off
setlocal DisableDelayedExpansion
set "CONVOXY_LAUNCHER=%~f0"
start "" /min powershell.exe -NoProfile -STA -WindowStyle Hidden -Command "try { $s=[IO.File]::ReadAllText($env:CONVOXY_LAUNCHER); & ([scriptblock]::Create(($s -split '(?m)^:CONVOXY_GUI\r?$',2)[1])) } catch { Add-Type -AssemblyName PresentationFramework; [void][Windows.MessageBox]::Show($_.Exception.GetBaseException().Message, 'CONVOXY') }"
exit /b
:CONVOXY_GUI
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName System.Drawing

$root = Split-Path -LiteralPath $env:CONVOXY_LAUNCHER
$urlFile = Join-Path $root 'site-url.txt'
$targetPage = 'https://YOUR-GITHUB-USERNAME.github.io/CONVOXY/'
if ([IO.File]::Exists($urlFile)) {
    $configuredUrl = ([IO.File]::ReadAllText($urlFile)).Trim()
    if ($configuredUrl -match '^https://') { $targetPage = $configuredUrl }
}
try { $siteUri = [Uri]$targetPage } catch { throw 'Set a valid HTTPS GitHub Pages URL in site-url.txt.' }
if ($siteUri.Scheme -ne 'https') { throw 'CONVOXY must be hosted on HTTPS so microphone access works. Set an https:// URL in site-url.txt.' }
$appHost = $siteUri.Host

# WebView2's WPF SDK is cached per Windows user. No external executor DLLs are used.
$cache = Join-Path $env:LOCALAPPDATA 'CONVOXY\webview2-sdk-1.0.4370.26'
$browserData = Join-Path $env:LOCALAPPDATA 'CONVOXY\BrowserData'

$imports = @'
using System;
using System.Runtime.InteropServices;
public static class ConvoxyNative {
    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    public static extern int SetCurrentProcessExplicitAppUserModelID(string id);
    public static void SetDarkCaption(IntPtr hwnd) {
        int enabled = 1, black = 0, white = 0xFFFFFF;
        if (DwmSetWindowAttribute(hwnd, 20, ref enabled, sizeof(int)) != 0)
            DwmSetWindowAttribute(hwnd, 19, ref enabled, sizeof(int));
        DwmSetWindowAttribute(hwnd, 35, ref black, sizeof(int));
        DwmSetWindowAttribute(hwnd, 36, ref white, sizeof(int));
    }
}
'@
Add-Type -TypeDefinition $imports
[void][ConvoxyNative]::SetCurrentProcessExplicitAppUserModelID('Convoxy.Desktop')

[xml]$xml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="CONVOXY" Width="1120" Height="720" MinWidth="760" MinHeight="480"
        WindowStartupLocation="CenterScreen" Background="#101114" Foreground="#ECEEF2"
        FontFamily="Segoe UI" UseLayoutRounding="True" SnapsToDevicePixels="True">
 <Window.Resources>
  <Style TargetType="Button">
   <Setter Property="Background" Value="#20232A"/>
   <Setter Property="Foreground" Value="#ECEEF2"/>
   <Setter Property="BorderBrush" Value="#444852"/>
   <Setter Property="BorderThickness" Value="1"/>
   <Setter Property="Padding" Value="10,5"/>
   <Setter Property="Template">
    <Setter.Value>
     <ControlTemplate TargetType="Button">
      <Border x:Name="Edge" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="5">
       <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center" Margin="{TemplateBinding Padding}"/>
      </Border>
      <ControlTemplate.Triggers>
       <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Edge" Property="BorderBrush" Value="#9290EF"/></Trigger>
       <Trigger Property="IsPressed" Value="True"><Setter TargetName="Edge" Property="Opacity" Value="0.74"/></Trigger>
       <Trigger Property="IsEnabled" Value="False"><Setter TargetName="Edge" Property="Opacity" Value="0.45"/></Trigger>
      </ControlTemplate.Triggers>
     </ControlTemplate>
    </Setter.Value>
   </Setter>
  </Style>
 </Window.Resources>
 <Grid>
  <Grid.RowDefinitions><RowDefinition Height="54"/><RowDefinition Height="*"/><RowDefinition Height="28"/></Grid.RowDefinitions>
  <Border Grid.Row="0" Background="#15171C" BorderBrush="#292C34" BorderThickness="0,0,0,1">
   <DockPanel Margin="17,0">
    <Border Width="30" Height="30" CornerRadius="10" Background="#9694F0" VerticalAlignment="Center" Margin="0,0,11,0">
     <TextBlock Text="C" Foreground="#11121A" FontSize="21" FontWeight="Bold" HorizontalAlignment="Center" VerticalAlignment="Center"/>
    </Border>
    <StackPanel VerticalAlignment="Center">
     <TextBlock Text="CONVOXY" FontSize="13" FontWeight="Bold" CharacterSpacing="120"/>
     <TextBlock Text="YOUR PEOPLE. YOUR CONVERSATIONS." Foreground="#858B97" FontSize="8" CharacterSpacing="90" Margin="0,2,0,0"/>
    </StackPanel>
    <TextBlock Name="HeaderStatus" Text="Starting secure app window…" Foreground="#858B97" FontSize="10" VerticalAlignment="Center" HorizontalAlignment="Right" DockPanel.Dock="Right"/>
   </DockPanel>
  </Border>
  <Grid Name="BrowserHost" Grid.Row="1" Background="#101114" ClipToBounds="True">
   <TextBlock Name="LoadingMessage" Text="Preparing CONVOXY…" Foreground="#9298A4" FontSize="13" HorizontalAlignment="Center" VerticalAlignment="Center"/>
  </Grid>
  <Border Grid.Row="2" Background="#15171C" BorderBrush="#292C34" BorderThickness="0,1,0,0">
   <DockPanel Margin="14,0">
    <TextBlock Text="CONVOXY DESKTOP" Foreground="#6F7581" FontSize="8" VerticalAlignment="Center"/>
    <TextBlock Name="FooterStatus" Text="MICROPHONE ACCESS IS LIMITED TO YOUR CONVOXY SITE" Foreground="#7A8090" FontSize="8" VerticalAlignment="Center" HorizontalAlignment="Right" DockPanel.Dock="Right"/>
   </DockPanel>
  </Border>
 </Grid>
</Window>
'@
$window = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader $xml))
$browserHost = $window.FindName('BrowserHost')
$loading = $window.FindName('LoadingMessage')
$headerStatus = $window.FindName('HeaderStatus')
$footerStatus = $window.FindName('FooterStatus')

function Set-Status([string]$message, [string]$footer) {
    $headerStatus.Text = $message
    if ($footer) { $footerStatus.Text = $footer }
}

$install = {
    param($cachePath)
    $ErrorActionPreference = 'Stop'
    if (Test-Path (Join-Path $cachePath 'ready')) { return }
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $parent = Split-Path $cachePath
    [void][IO.Directory]::CreateDirectory($parent)
    $stage = Join-Path $parent ([guid]::NewGuid().ToString())
    [void][IO.Directory]::CreateDirectory($stage)
    try {
        $zip = Join-Path $stage 'webview2.nupkg'
        Invoke-WebRequest -UseBasicParsing 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4370.26/microsoft.web.webview2.1.0.4370.26.nupkg' -OutFile $zip
        Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $stage 'sdk')
        Remove-Item -LiteralPath $zip -Force
        [IO.File]::WriteAllText((Join-Path $stage 'ready'), 'ready')
        try { [IO.Directory]::Move($stage, $cachePath) }
        catch { if (-not (Test-Path (Join-Path $cachePath 'ready'))) { throw } }
    } finally {
        if (Test-Path $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
    }
}

function Open-ConvoxyBrowser {
    $sdk = Join-Path $cache 'sdk'
    $arch = if ([Environment]::Is64BitProcess) { 'x64' } else { 'x86' }
    $native = Join-Path $sdk "runtimes\win-$arch\native"
    if (-not (Test-Path $native)) { throw 'The WebView2 browser files are incomplete. Close CONVOXY and launch it again.' }
    $env:PATH = "$native;$env:PATH"
    $env:WEBVIEW2_USER_DATA_FOLDER = $browserData

    $wpf = Get-ChildItem (Join-Path $sdk 'lib') -Recurse -Filter Microsoft.Web.WebView2.Wpf.dll |
        Where-Object { $_.Directory.Name -match '^net4' } | Select-Object -First 1
    if (-not $wpf) { throw 'The WebView2 WPF components could not be found.' }
    [void][Reflection.Assembly]::LoadFrom((Join-Path $wpf.DirectoryName 'Microsoft.Web.WebView2.Core.dll'))
    [void][Reflection.Assembly]::LoadFrom($wpf.FullName)

    $web = New-Object Microsoft.Web.WebView2.Wpf.WebView2
    $web.Visibility = 'Hidden'
    $web.DefaultBackgroundColor = [Drawing.Color]::FromArgb(16,17,20)
    [void]$browserHost.Children.Add($web)
    $web.Add_CoreWebView2InitializationCompleted({
        param($sender, $eventArgs)
        try {
            if (-not $eventArgs.IsSuccess) { throw $eventArgs.InitializationException }
            $core = $sender.CoreWebView2
            $core.Settings.AreHostObjectsAllowed = $false
            $core.Settings.IsWebMessageEnabled = $false
            $core.Settings.IsStatusBarEnabled = $false
            $core.Settings.IsZoomControlEnabled = $true
            $core.Settings.AreDefaultContextMenusEnabled = $true
            $core.Add_NavigationStarting({
                param($source, $e)
                try {
                    $uri = [Uri]$e.Uri
                    if ($uri.Scheme -ne 'https' -or $uri.Host -ne $appHost) { $e.Cancel = $true }
                } catch { $e.Cancel = $true }
            })
            $core.Add_NewWindowRequested({ param($source, $e) $e.Handled = $true })
            $core.Add_PermissionRequested({
                param($source, $e)
                try {
                    $origin = [Uri]$e.Uri
                    if ($origin.Scheme -eq 'https' -and $origin.Host -eq $appHost -and
                        $e.PermissionKind -eq [Microsoft.Web.WebView2.Core.CoreWebView2PermissionKind]::Microphone) {
                        $e.State = [Microsoft.Web.WebView2.Core.CoreWebView2PermissionState]::Allow
                    } elseif ($e.PermissionKind -eq [Microsoft.Web.WebView2.Core.CoreWebView2PermissionKind]::Camera) {
                        $e.State = [Microsoft.Web.WebView2.Core.CoreWebView2PermissionState]::Deny
                    }
                } catch { }
            })
            $core.Add_NavigationCompleted({
                param($source, $e)
                if ($e.IsSuccess) {
                    $loading.Visibility = 'Collapsed'
                    $sender.Visibility = 'Visible'
                    Set-Status 'CONVOXY is ready' 'MICROPHONE AUTO-ALLOWED FOR THIS SITE · WINDOWS PRIVACY SETTINGS STILL APPLY'
                } else {
                    $loading.Text = "Could not load CONVOXY ($($e.WebErrorStatus)). Check site-url.txt and your internet connection."
                    Set-Status 'Page load failed' 'CHECK YOUR GITHUB PAGES URL IN site-url.txt'
                }
            })
            $core.Add_ProcessFailed({
                $loading.Visibility = 'Visible'
                $loading.Text = 'The embedded browser stopped. Close and reopen CONVOXY.'
                Set-Status 'Browser stopped' 'REOPEN CONVOXY TO RETRY'
            })
            $core.Navigate($targetPage)
        } catch {
            $loading.Visibility = 'Visible'
            $loading.Text = 'WebView2 could not start. Install Microsoft Edge WebView2 Runtime, then reopen CONVOXY.'
            Set-Status 'Browser setup needed' 'INSTALL THE MICROSOFT EDGE WEBVIEW2 RUNTIME'
            [void][Windows.MessageBox]::Show($window, $_.Exception.GetBaseException().Message + "`n`nWebView2 Runtime: https://developer.microsoft.com/microsoft-edge/webview2/", 'CONVOXY')
        }
    })
    [void]$web.EnsureCoreWebView2Async($null)
}

$poll = New-Object Windows.Threading.DispatcherTimer
$poll.Interval = [TimeSpan]::FromMilliseconds(400)
$poll.Add_Tick({
    if ($job.State -in @('Completed','Failed','Stopped')) {
        $poll.Stop()
        try {
            Receive-Job $job -ErrorAction Stop | Out-Null
            Open-ConvoxyBrowser
        } catch {
            $loading.Text = 'Could not prepare the embedded browser. Check your internet connection and try again.'
            Set-Status 'Browser setup failed' 'WEBVIEW2 SDK DOWNLOAD FAILED'
            [void][Windows.MessageBox]::Show($window, $_.Exception.GetBaseException().Message, 'CONVOXY')
        }
    }
})

$window.Add_SourceInitialized({
    $interop = [System.Windows.Interop.WindowInteropHelper]::new($window)
    [ConvoxyNative]::SetDarkCaption($interop.Handle)
})
$window.Add_Loaded({
    Set-Status 'Preparing secure browser window' 'PLEASE KEEP THIS WINDOW OPEN WHILE CONVOXY LOADS'
    if (Test-Path (Join-Path $cache 'ready')) {
        try { Open-ConvoxyBrowser }
        catch {
            $loading.Text = 'Could not start WebView2. Install Microsoft Edge WebView2 Runtime and reopen CONVOXY.'
            Set-Status 'Browser setup needed' 'INSTALL THE MICROSOFT EDGE WEBVIEW2 RUNTIME'
            [void][Windows.MessageBox]::Show($window, $_.Exception.GetBaseException().Message, 'CONVOXY')
        }
    } else {
        $loading.Text = 'Installing the embedded browser for the first launch…'
        $job = Start-Job -ScriptBlock $install -ArgumentList $cache
        $poll.Start()
    }
})
$window.Add_Closed({
    $poll.Stop()
    if ($job) { Remove-Job $job -Force -ErrorAction SilentlyContinue }
})
[void]$window.ShowDialog()
