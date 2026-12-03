<?php
declare(strict_types=1);

const LANDING_GATEWAY = '__LANDING_GATEWAY__';
const ALLOWED_ROUTES = '__ALLOWED_ROUTES__';
const MAX_BODY_BYTES = 16384;

function respondError(int $status, string $code, string $message): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode(['success' => false, 'code' => $code, 'message' => $message]);
}

$requestUri = $_SERVER['REQUEST_URI'] ?? '';
[$path] = explode('?', $requestUri, 2);
$method = $_SERVER['REQUEST_METHOD'] ?? '';
$routes = json_decode(ALLOWED_ROUTES, true);
$allowed = $routes[$path] ?? null;
if (!$allowed || strlen($requestUri) > 4096 || preg_match('/[\x00-\x20\x7f]/', $requestUri)) {
    respondError(404, 'ROUTE_NOT_FOUND', 'La ruta no existe.');
    return;
}
if (!in_array($method, $allowed, true)) {
    header('Allow: ' . implode(', ', $allowed));
    respondError(405, 'METHOD_NOT_ALLOWED', 'Método no permitido.');
    return;
}
if (!function_exists('curl_init')) {
    respondError(503, 'RELAY_UNAVAILABLE', 'El servicio no está disponible.');
    return;
}

$requestHeaders = [];
$headerNames = ['HTTP_ACCEPT' => 'Accept', 'HTTP_ORIGIN' => 'Origin'];
if ($method === 'POST') {
    $headerNames['CONTENT_TYPE'] = 'Content-Type';
}
foreach ($headerNames as $serverKey => $headerName) {
    $value = $_SERVER[$serverKey] ?? '';
    if ($value !== '' && strlen($value) <= 1024 && !preg_match('/[\r\n]/', $value)) {
        $requestHeaders[] = $headerName . ': ' . $value;
    }
}
if ($path === '/leads' && $method === 'GET') {
    $authorization = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
    if (preg_match('/^Bearer [\x21-\x7e]{1,4096}$/D', $authorization)) {
        $requestHeaders[] = 'Authorization: ' . $authorization;
    }
}
if ($path !== '/leads' && $path !== '/api/health') {
    $session = $_COOKIE['pf_docs_session'] ?? '';
    if (is_string($session) && preg_match('/^[A-Za-z0-9._-]{1,8192}$/D', $session)) {
        $requestHeaders[] = 'Cookie: pf_docs_session=' . $session;
    }
}

$upstream = curl_init(LANDING_GATEWAY . $requestUri);
$responseHeaders = [];
curl_setopt_array($upstream, [
    CURLOPT_CUSTOMREQUEST => $method,
    CURLOPT_HTTPHEADER => $requestHeaders,
    CURLOPT_FOLLOWLOCATION => false,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_CONNECTTIMEOUT => 5,
    CURLOPT_TIMEOUT => 25,
    CURLOPT_HEADERFUNCTION => static function ($handle, string $line) use (&$responseHeaders): int {
        if (strpos($line, 'HTTP/') === 0) {
            $responseHeaders = [];
        } elseif (strpos($line, ':') !== false) {
            [$name, $value] = explode(':', $line, 2);
            $responseHeaders[] = [strtolower($name), trim($value)];
        }
        return strlen($line);
    },
]);
if ($method === 'HEAD') {
    curl_setopt($upstream, CURLOPT_NOBODY, true);
}
if ($method === 'POST') {
    $body = file_get_contents('php://input', false, null, 0, MAX_BODY_BYTES + 1);
    if ($body === false || strlen($body) > MAX_BODY_BYTES) {
        respondError(413, 'PAYLOAD_TOO_LARGE', 'El body supera el tamaño permitido.');
        return;
    }
    curl_setopt($upstream, CURLOPT_POSTFIELDS, $body);
}

$response = curl_exec($upstream);
$status = curl_getinfo($upstream, CURLINFO_RESPONSE_CODE);
curl_close($upstream);
if ($response === false || $status < 200 || $status > 599) {
    respondError(502, 'RELAY_UNAVAILABLE', 'No se pudo conectar con el servicio.');
    return;
}

http_response_code($status);
$allowedHeaders = [
    'content-type', 'content-security-policy', 'cross-origin-resource-policy',
    'referrer-policy', 'x-content-type-options', 'x-frame-options',
    'x-request-id', 'retry-after',
];
foreach ($responseHeaders as [$name, $value]) {
    if (preg_match('/[\r\n]/', $value)) continue;
    if (in_array($name, $allowedHeaders, true)) header($name . ': ' . $value);
    if ($name === 'location' && $value === '/portal.html') header('Location: ' . $value, true, $status);
    if ($name === 'set-cookie' && in_array($path, ['/portal-api/login', '/portal-api/logout'], true) &&
        strpos($value, 'pf_docs_session=') === 0 && !preg_match('/;\s*domain\s*=/i', $value)) {
        header('Set-Cookie: ' . $value, false);
    }
}
header('Cache-Control: no-store');
if ($method !== 'HEAD') echo $response;
