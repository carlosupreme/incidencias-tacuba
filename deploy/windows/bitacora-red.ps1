<#
.SYNOPSIS
    Revisa y configura cómo llega la red local a la Bitácora que corre dentro de WSL.

.DESCRIPTION
    Los usuarios entran por la IP de la máquina Windows. Con WSL en modo NAT (el
    normal), Windows tiene que reenviar cada puerto a la IP interna de WSL, y esa
    IP cambia cada vez que WSL o Windows se reinician.

    Sin opciones sólo revisa y explica lo que encuentra: no cambia nada.

    -Aplicar              Reenvía los puertos de la Bitácora (los de su .env) a WSL
                          y los abre en el firewall. No toca los reenvíos de otras
                          apps (por ejemplo el nginx con Laravel).
    -IncluirOtrasApps     Con -Aplicar: también actualiza los reenvíos de otras apps
                          que apuntan a una IP vieja de WSL. Conserva sus puertos.
    -ProgramarAlArranque  Crea una tarea que, al encender Windows, levanta WSL,
                          rehace el reenvío y mantiene WSL encendido.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File C:\ProgramData\Bitacora\bitacora-red.ps1
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File C:\ProgramData\Bitacora\bitacora-red.ps1 -Aplicar
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File C:\ProgramData\Bitacora\bitacora-red.ps1 -ProgramarAlArranque
#>
[CmdletBinding()]
param(
    [string]$Distro = "",
    [string]$Carpeta = "/opt/bitacora",
    [switch]$Aplicar,
    [switch]$IncluirOtrasApps,
    [switch]$ProgramarAlArranque,
    # Lo usa la tarea programada: aplica y deja WSL encendido.
    [switch]$MantenerVivo
)

$ErrorActionPreference = "Continue"
$env:WSL_UTF8 = "1"
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }

$NombreTarea = "Bitacora - red de WSL"
$ReglaFirewall = "Bitacora (WSL)"
$CarpetaWindows = Join-Path $env:ProgramData "Bitacora"
$RegistroArchivo = Join-Path $CarpetaWindows "red.log"
# Identificador fijo con el que Windows reconoce a la máquina virtual de WSL en su firewall.
$WslVmCreatorId = "{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}"

if ($MantenerVivo) {
    New-Item -ItemType Directory -Force $CarpetaWindows | Out-Null
    Start-Transcript -Path $RegistroArchivo -Append | Out-Null
}

function Titulo($texto) { Write-Host ""; Write-Host "== $texto" -ForegroundColor Cyan }
function Bien($texto) { Write-Host "  [ok] $texto" -ForegroundColor Green }
function Ojo($texto) { Write-Host "  [!]  $texto" -ForegroundColor Yellow }
function Mal($texto) { Write-Host "  [x]  $texto" -ForegroundColor Red }
function Nota($texto) { Write-Host "       $texto" }
function Terminar($codigo) { if ($MantenerVivo) { Stop-Transcript | Out-Null }; exit $codigo }

# Ejecuta un programa dentro de WSL, sin pasar por un shell, y devuelve su salida como texto.
function Wsl {
    $previo = @()
    if ($Distro) { $previo = @("-d", $Distro) }
    $salida = & wsl.exe @previo @args 2>&1 | ForEach-Object { "$_" }
    return (($salida -join "`n") -replace "`0", "").Trim()
}

function EsAdmin {
    $yo = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
    return $yo.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# ¿Alguien contesta en ese puerto? Con límite de tiempo: Test-NetConnection tarda demasiado cuando no.
function Responde([string]$ip, [int]$puerto) {
    $cliente = New-Object System.Net.Sockets.TcpClient
    try {
        $intento = $cliente.BeginConnect($ip, $puerto, $null, $null)
        if (-not $intento.AsyncWaitHandle.WaitOne(2000)) { return $false }
        $cliente.EndConnect($intento)
        return $true
    } catch { return $false } finally { $cliente.Close() }
}

function ReglasPortproxy {
    $reglas = @()
    foreach ($linea in (netsh interface portproxy show v4tov4)) {
        if ($linea -match '^\s*(\S+)\s+(\d+)\s+(\S+)\s+(\d+)\s*$') {
            $reglas += [pscustomobject]@{ Escucha = $Matches[1]; Puerto = [int]$Matches[2]; Destino = $Matches[3]; PuertoDestino = [int]$Matches[4] }
        }
    }
    return $reglas
}

# Las IP internas de WSL en modo NAT salen de 172.16.0.0/12.
function EsIpDeWsl([string]$ip) { return $ip -match '^172\.(1[6-9]|2\d|3[01])\.' }

function ProcesosEscuchando([int]$puerto) {
    $conexiones = Get-NetTCPConnection -State Listen -LocalPort $puerto -ErrorAction SilentlyContinue
    $nombres = @()
    foreach ($c in $conexiones) {
        $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
        if ($p) { $nombres += $p.ProcessName } else { $nombres += "pid $($c.OwningProcess)" }
    }
    return ($nombres | Select-Object -Unique)
}

function FirewallAbierto([int]$puerto) {
    $filtros = Get-NetFirewallPortFilter -Protocol TCP -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -contains "$puerto" }
    if (-not $filtros) { return $false }
    $reglas = $filtros | Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq "True" -and $_.Direction -eq "Inbound" -and $_.Action -eq "Allow" }
    return [bool]$reglas
}

# ---------------------------------------------------------------- Tarea al arranque
if ($ProgramarAlArranque) {
    if (-not (EsAdmin)) { Mal "Abre PowerShell como administrador para crear la tarea."; Terminar 1 }
    New-Item -ItemType Directory -Force $CarpetaWindows | Out-Null
    $destino = Join-Path $CarpetaWindows "bitacora-red.ps1"
    if ($PSCommandPath -and ((Resolve-Path $PSCommandPath).Path -ne $destino)) { Copy-Item $PSCommandPath $destino -Force }

    Titulo "Tarea al encender Windows"
    Nota "WSL es de cada usuario: la tarea corre con tu cuenta, aunque nadie inicie sesión."
    $credencial = Get-Credential -UserName "$env:USERDOMAIN\$env:USERNAME" -Message "Contraseña de Windows de $env:USERNAME (la tarea la usa para arrancar WSL)"
    if (-not $credencial) { Mal "Sin contraseña no se puede crear la tarea."; Terminar 1 }

    $argumentos = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$destino`" -Aplicar -MantenerVivo -Carpeta `"$Carpeta`""
    if ($Distro) { $argumentos += " -Distro `"$Distro`"" }
    if ($IncluirOtrasApps) { $argumentos += " -IncluirOtrasApps" }
    $accion = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $argumentos
    $disparador = New-ScheduledTaskTrigger -AtStartup
    $disparador.Delay = "PT1M"
    $ajustes = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $NombreTarea -Action $accion -Trigger $disparador -Settings $ajustes -User $credencial.UserName -Password $credencial.GetNetworkCredential().Password -RunLevel Highest -Force | Out-Null
    Bien "Tarea `"$NombreTarea`" creada. Al encender Windows espera un minuto, levanta WSL y rehace el reenvío."
    Nota "Registro: $RegistroArchivo"
    Start-ScheduledTask -TaskName $NombreTarea
    Bien "Tarea iniciada ahora mismo; puedes comprobarlo corriendo este script sin opciones."
    Terminar 0
}

# ---------------------------------------------------------------- Datos
Titulo "Red"
if ($MantenerVivo) { Write-Host "  $(Get-Date -Format s) arranque de la tarea" }

$wslIp = ""
for ($i = 0; $i -lt 40 -and -not $wslIp; $i++) {
    $ruta = Wsl -e ip -4 route get 1.1.1.1
    if ($ruta -match 'src (\d+\.\d+\.\d+\.\d+)') { $wslIp = $Matches[1] } else { Start-Sleep -Seconds 3 }
}
if (-not $wslIp) { Mal "WSL no respondió. Prueba abrir Ubuntu una vez y vuelve a correr este script."; Nota (Wsl -e true); Terminar 1 }

$config = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq "Up" } | Select-Object -First 1
$winIp = @($config.IPv4Address.IPAddress)[0]
$mirrored = ($wslIp -eq $winIp)

Bien "IP de Windows (a la que entran los usuarios): $winIp"
Bien "IP de WSL: $wslIp"
if ($mirrored) { Bien "WSL en modo mirrored: comparte la IP de Windows, no hace falta reenviar puertos." }
else { Nota "WSL en modo NAT: Windows debe reenviar los puertos a $wslIp, y esa IP cambia al reiniciar." }

function LeerConfiguracion([string]$ruta) {
    $datos = @{}
    foreach ($linea in ((Wsl -u root -e cat "$ruta/.env") -split "`n")) { if ($linea -match '^\s*([A-Z_]+)=(.*)$') { $datos[$Matches[1]] = $Matches[2].Trim() } }
    return $datos
}

# Dónde quedó instalada dentro de WSL: la indicada, la de los contenedores que ya corren, o la que se encuentre.
function BuscarCarpeta {
    $id = ((Wsl -u root -e docker ps -q --filter "label=com.docker.compose.service=caddy") -split "`n")[0]
    if ($id) {
        try {
            $etiquetas = (Wsl -u root -e docker inspect --format "{{json .Config.Labels}}" $id) | ConvertFrom-Json
            $ruta = $etiquetas.'com.docker.compose.project.working_dir'
            if ($ruta) { return $ruta }
        } catch { }
    }
    $encontrados = Wsl -u root -e find /opt /home /root /srv -maxdepth 4 -path "*/deploy/instalar.sh"
    foreach ($archivo in ($encontrados -split "`n")) {
        if ($archivo -match '^(/.+)/deploy/instalar\.sh$' -and (LeerConfiguracion $Matches[1]).ContainsKey("SERVER_IP")) { return $Matches[1] }
    }
    return ""
}

$cfg = LeerConfiguracion $Carpeta
if (-not $cfg.ContainsKey("SERVER_IP")) {
    $otra = BuscarCarpeta
    if ($otra -and $otra -ne $Carpeta) {
        Bien "La Bitácora está en $otra dentro de WSL (no en $Carpeta)."
        $Carpeta = $otra
        $cfg = LeerConfiguracion $Carpeta
    }
}
if ($cfg.ContainsKey("SERVER_IP")) {
    $nombreDistro = $Distro; if (-not $nombreDistro) { $nombreDistro = Wsl -e printenv WSL_DISTRO_NAME }
    Bien "Instalación en WSL: $Carpeta"
    Nota "Desde Windows (Explorador o PowerShell): \\wsl.localhost\$nombreDistro$($Carpeta -replace '/', '\')"
}
if (-not $cfg.ContainsKey("SERVER_IP")) {
    Mal "No encontré la configuración de la Bitácora en WSL ($Carpeta/.env). Corre primero deploy/instalar.sh, o indica -Carpeta."
    Terminar 1
}
$puertoHttp = 80; if ($cfg["HTTP_PORT"]) { $puertoHttp = [int]$cfg["HTTP_PORT"] }
$puertoHttps = 443; if ($cfg["HTTPS_PORT"]) { $puertoHttps = [int]$cfg["HTTPS_PORT"] }
$puertoPanel = 0; if ($cfg["MANAGER_PORT"]) { $puertoPanel = [int]$cfg["MANAGER_PORT"] }
$dominio = $cfg["DOMAIN"]
$puertoDominio = 0; if ($dominio -and $cfg["DOMAIN_PORT"]) { $puertoDominio = [int]$cfg["DOMAIN_PORT"] }

# Puerto de Windows -> puerto dentro de WSL. Con dominio, el 443 de Windows llega
# al HTTPS de la Bitácora para que la dirección no lleve puerto.
# (Un diccionario normal: en uno [ordered], $mapa[8081] se lee como posición y no como llave.)
$mapa = @{}
$nuestros = @()
function AgregarPuerto([int]$windows, [int]$wsl) {
    if ($windows -and -not $script:mapa.ContainsKey($windows)) { $script:mapa[$windows] = $wsl; $script:nuestros += $windows }
}
AgregarPuerto $puertoHttp $puertoHttp
AgregarPuerto $puertoHttps $puertoHttps
AgregarPuerto $puertoPanel $puertoPanel
AgregarPuerto $puertoDominio $puertoHttps

if ($cfg["SERVER_IP"] -ne $winIp) {
    Ojo "La Bitácora tiene guardada la IP $($cfg["SERVER_IP"]), pero Windows tiene $winIp."
    Nota "El certificado es para la IP guardada. En Ubuntu (WSL): sudo $Carpeta/deploy/instalar.sh --ip $winIp"
} else { Bien "El certificado de la Bitácora es para $winIp" }

$contenedores = Wsl -u root -e docker ps --filter "label=com.docker.compose.project.working_dir=$Carpeta" --format "{{.Names}}: {{.Status}}"
if ($contenedores -match "caddy" -and $contenedores -match "app") { Bien "Contenedores de la Bitácora corriendo en WSL" }
else { Ojo "No veo corriendo los contenedores de la Bitácora en WSL. En Ubuntu: cd $Carpeta && docker compose ps" }
$wslConf = Wsl -u root -e cat /etc/wsl.conf
if ($wslConf -notmatch 'systemd\s*=\s*true') { Ojo "WSL no tiene systemd activo: Docker no arranca solo. Agrega [boot] systemd=true en /etc/wsl.conf y reinicia WSL (wsl --shutdown)." }

# ---------------------------------------------------------------- Aplicar
if ($Aplicar) {
    Titulo "Aplicando"
    if (-not (EsAdmin)) { Mal "Abre PowerShell como administrador para aplicar cambios."; Terminar 1 }

    if (-not $mirrored) {
        # El reenvío de puertos depende del servicio Aplicación auxiliar IP.
        Set-Service iphlpsvc -StartupType Automatic -ErrorAction SilentlyContinue
        Start-Service iphlpsvc -ErrorAction SilentlyContinue

        $reglas = ReglasPortproxy
        foreach ($puerto in $nuestros) {
            $destino = $mapa[$puerto]
            # Nunca se le quita un puerto a otra app.
            $ajena = $reglas | Where-Object { $_.Puerto -eq $puerto -and $_.PuertoDestino -ne $destino }
            if ($ajena) {
                Mal "El puerto $puerto de Windows ya lo reenvía otra app (a $($ajena[0].Destino):$($ajena[0].PuertoDestino)). No lo toco."
                Nota "Reinstala la Bitácora con otro puerto: sudo $Carpeta/deploy/instalar.sh --puerto-http N --puerto-https N"
                Terminar 1
            }
            $propia = $reglas | Where-Object { $_.Puerto -eq $puerto }
            $procesos = ProcesosEscuchando $puerto | Where-Object { $_ -ne "svchost" -and $_ -ne "wslrelay" }
            if ($procesos -and -not $propia) {
                Mal "El puerto $puerto de Windows lo usa $($procesos -join ', '). No lo toco."
                Nota "Reinstala la Bitácora con otro puerto: sudo $Carpeta/deploy/instalar.sh --puerto-http N --puerto-https N"
                Terminar 1
            }
            netsh interface portproxy delete v4tov4 listenport=$puerto listenaddress=0.0.0.0 2>&1 | Out-Null
            netsh interface portproxy add v4tov4 listenport=$puerto listenaddress=0.0.0.0 connectport=$destino connectaddress=$wslIp | Out-Null
            Bien "Windows ${puerto} -> WSL ${wslIp}:${destino}"
        }
        if ($IncluirOtrasApps) {
            foreach ($regla in ($reglas | Where-Object { $nuestros -notcontains $_.Puerto -and (EsIpDeWsl $_.Destino) -and $_.Destino -ne $wslIp })) {
                netsh interface portproxy delete v4tov4 listenport=$($regla.Puerto) listenaddress=$($regla.Escucha) 2>&1 | Out-Null
                netsh interface portproxy add v4tov4 listenport=$($regla.Puerto) listenaddress=$($regla.Escucha) connectport=$($regla.PuertoDestino) connectaddress=$wslIp | Out-Null
                Bien "Otra app: Windows $($regla.Puerto) ahora -> WSL ${wslIp}:$($regla.PuertoDestino) (antes $($regla.Destino))"
            }
        }
    }

    Remove-NetFirewallRule -DisplayName $ReglaFirewall -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName $ReglaFirewall -Direction Inbound -Protocol TCP -LocalPort $nuestros -Action Allow -Profile Any | Out-Null
    Bien "Firewall de Windows: entrada permitida a $($nuestros -join ' y ')"
    if ($mirrored -and (Get-Command New-NetFirewallHyperVRule -ErrorAction SilentlyContinue)) {
        Remove-NetFirewallHyperVRule -Name "Bitacora" -ErrorAction SilentlyContinue
        New-NetFirewallHyperVRule -Name "Bitacora" -DisplayName $ReglaFirewall -Direction Inbound -VMCreatorId $WslVmCreatorId -Protocol TCP -LocalPorts $nuestros | Out-Null
        Bien "Firewall de Hyper-V (modo mirrored): entrada permitida a $($nuestros -join ' y ')"
    }
}

# ---------------------------------------------------------------- Revisión
Titulo "Reenvíos de puertos de Windows a WSL (portproxy)"
$reglas = ReglasPortproxy
if (-not $reglas) { Nota "No hay ninguno." }
foreach ($regla in $reglas) {
    $quien = "otra app"; if ($nuestros -contains $regla.Puerto) { $quien = "Bitácora" }
    $texto = "$($regla.Escucha):$($regla.Puerto) -> $($regla.Destino):$($regla.PuertoDestino)  ($quien)"
    if ($regla.Destino -eq $wslIp) { Bien $texto }
    elseif (EsIpDeWsl $regla.Destino) {
        Ojo "$texto apunta a una IP vieja de WSL; hoy WSL es $wslIp."
        if ($quien -eq "Bitácora") { Nota "Corre este script con -Aplicar." } else { Nota "Si esa app dejó de abrir tras un reinicio, es esto: -Aplicar -IncluirOtrasApps lo actualiza." }
    }
    else { Nota $texto }
}

Titulo "Puertos de la Bitácora"
$problemas = 0
foreach ($puerto in $nuestros) {
    $destino = $mapa[$puerto]
    $tipo = "HTTP, para bajar el certificado"
    if ($puerto -eq $puertoHttps) { $tipo = "HTTPS, la app" }
    if ($puerto -eq $puertoPanel) { $tipo = "HTTPS, panel de Evolution" }
    if ($puerto -eq $puertoDominio -and $destino -ne $puerto) { $tipo = "HTTPS con dominio, llega al $destino de WSL" }
    Write-Host "  Puerto $puerto ($tipo)"
    if (Responde $wslIp $destino) { Bien "Responde dentro de WSL" } else { Mal "No responde dentro de WSL ($wslIp). Revisa en Ubuntu: cd $Carpeta && docker compose ps"; $problemas++ }
    if (-not $mirrored) {
        $regla = $reglas | Where-Object { $_.Puerto -eq $puerto } | Select-Object -First 1
        if (-not $regla) { Mal "Windows no lo reenvía a WSL. Corre este script con -Aplicar."; $problemas++ }
        elseif ($regla.PuertoDestino -ne $destino) { Mal "Windows lo reenvía a otra app ($($regla.Destino):$($regla.PuertoDestino))."; $problemas++ }
        elseif ($regla.Destino -ne $wslIp) { Mal "El reenvío apunta a $($regla.Destino), una IP vieja de WSL. Corre este script con -Aplicar."; $problemas++ }
        else { Bien "Windows lo reenvía a WSL" }
    }
    $procesos = ProcesosEscuchando $puerto | Where-Object { $_ -ne "svchost" -and $_ -ne "wslrelay" }
    if ($procesos) { Ojo "En Windows también escucha: $($procesos -join ', ')" }
    if (FirewallAbierto $puerto) { Bien "Abierto en el firewall de Windows" } else { Mal "Cerrado en el firewall de Windows. Corre este script con -Aplicar."; $problemas++ }
    if (Responde $winIp $puerto) { Bien "Responde en ${winIp}:${puerto}" } else { Mal "No responde en ${winIp}:${puerto}"; $problemas++ }
}

$tarea = Get-ScheduledTask -TaskName $NombreTarea -ErrorAction SilentlyContinue
# También vale otra tarea de arranque que llame a este script (por ejemplo, la que ya levanta WSL para otra app).
$otraTarea = $null
if (-not $tarea) {
    foreach ($t in (Get-ScheduledTask -ErrorAction SilentlyContinue)) {
        foreach ($accion in $t.Actions) {
            $texto = "$($accion.Execute) $($accion.Arguments)"
            if ($texto -match "bitacora-red") { $otraTarea = $t; break }
            if ($texto -match '([A-Za-z]:\\[^"]+?\.ps1)' -and (Test-Path $Matches[1]) -and ((Get-Content $Matches[1] -Raw -ErrorAction SilentlyContinue) -match "bitacora-red")) { $otraTarea = $t; break }
        }
        if ($otraTarea) { break }
    }
}
Titulo "Después de reiniciar Windows"
if ($mirrored) { Nota "En modo mirrored no hay reenvío que rehacer; sólo hace falta que WSL arranque." }
if ($tarea) { Bien "La tarea `"$NombreTarea`" levanta WSL y rehace el reenvío ($($tarea.State))." }
elseif ($otraTarea) { Bien "La tarea `"$($otraTarea.TaskName)`" llama a este script al arrancar y rehace el reenvío." }
else { Ojo "Nada rehace el reenvío ni arranca WSL al encender Windows. Crea la tarea con -ProgramarAlArranque." }

$sufijo = ""; if ($puertoHttps -ne 443) { $sufijo = ":$puertoHttps" }
$sufijoHttp = ""; if ($puertoHttp -ne 80) { $sufijoHttp = ":$puertoHttp" }
Write-Host ""
if ($problemas -eq 0) {
    Write-Host "Listo. Desde cualquier equipo de la red:" -ForegroundColor Green
    Write-Host "  App:          https://$winIp$sufijo"
    Write-Host "  Certificado:  http://$winIp$sufijoHttp/certificado.crt"
    if ($puertoPanel) { Write-Host "  Panel de WhatsApp (Evolution): https://${winIp}:$puertoPanel/manager" }
    if ($dominio) {
        $sufijoDominio = ""
        $publico = $puertoDominio; if (-not $publico) { $publico = $puertoHttps }
        if ($publico -ne 443) { $sufijoDominio = ":$publico" }
        Write-Host "  Con dominio:  https://$dominio$sufijoDominio   (panel: https://${dominio}:$puertoPanel/manager)"
    }
} else {
    Write-Host "Hay $problemas cosa(s) por resolver (arriba, en rojo)." -ForegroundColor Yellow
}

if ($MantenerVivo) {
    # WSL se apaga solo si nadie lo usa; este proceso lo mantiene encendido mientras Windows esté arriba.
    Write-Host "  $(Get-Date -Format s) manteniendo WSL encendido"
    Stop-Transcript | Out-Null
    $previo = @(); if ($Distro) { $previo = @("-d", $Distro) }
    & wsl.exe @previo -u root -e sleep infinity
}
