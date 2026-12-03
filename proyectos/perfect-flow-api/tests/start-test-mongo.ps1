param(
    [string] $MongoExecutable = (Join-Path $env:ProgramFiles 'MongoDB/Server/9.0/bin/mongod.exe')
)

$ErrorActionPreference = 'Stop'
$apiPath = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$dataPath = Join-Path $apiPath '.test-mongo'
$port = 27028

$socket = [System.Net.Sockets.TcpClient]::new()
try {
    try { $socket.Connect('127.0.0.1', $port) }
    catch [System.Net.Sockets.SocketException] {}
    if ($socket.Connected) {
        Write-Output "Ya hay una instancia escuchando en 127.0.0.1:$port."
        return
    }
} finally {
    $socket.Dispose()
}

if (-not (Test-Path -LiteralPath $MongoExecutable -PathType Leaf)) {
    throw 'Indica la ruta de mongod.exe con -MongoExecutable.'
}
if (-not (Test-Path -LiteralPath (Join-Path $dataPath 'WiredTiger') -PathType Leaf)) {
    throw 'Falta el directorio local de la réplica de pruebas aprovisionada.'
}
$logPath = Join-Path $dataPath 'mongod.log'
Start-Process -FilePath $MongoExecutable -ArgumentList @(
    '--dbpath', ('"' + $dataPath + '"'), '--bind_ip', '127.0.0.1', '--port', "$port",
    '--replSet', 'pfLab', '--setParameter', 'diagnosticDataCollectionEnabled=false',
    '--logpath', ('"' + $logPath + '"'), '--logappend'
) -WindowStyle Hidden
Write-Output "MongoDB de pruebas iniciado en 127.0.0.1:$port."
