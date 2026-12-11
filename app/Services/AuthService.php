<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\Database;
use App\Core\Session;
use App\Repositories\UserRepository;
use PDO;

class AuthService {
    private UserRepository $userRepo;
    private PDO $db;
    private const MAX_LOGIN_ATTEMPTS = 5;
    private const LOCK_TIME_SECONDS = 300; // 5 minute cooldown lock

    public function __construct() {
        $this->userRepo = new UserRepository();
        $this->db = Database::getConnection();
    }

    /**
     * Validate credentials and login user with brute force checks [1.1.1]
     */
    public function authenticate(string $email, string $password): array {
        $normalizedEmail = $this->normalizeEmail($email);

        if ($this->isLockedOut($normalizedEmail)) {
            return ['success' => false, 'error' => 'Too many login failures. Please try again in 5 minutes.'];
        }

        $user = $this->userRepo->findByEmail($normalizedEmail);

        if (!$user || !password_verify($password, $user['password'])) {
            $this->incrementAttempts($normalizedEmail);
            return ['success' => false, 'error' => 'Incorrect email address or password.'];
        }

        if ($user['status'] === 'Suspended') {
            return ['success' => false, 'error' => 'Your account is suspended. Contact administration.'];
        }

        // Authentication Successful: Reset login attempts
        $this->resetAttempts($normalizedEmail);

        return ['success' => true, 'user' => $user];
    }

    /**
     * Re-check the signed-in account on every request (LMR-52).
     * A deleted or suspended account loses its existing session, and a changed role takes effect immediately.
     */
    public function revalidateSession(): void {
        $userId = (int)(Session::get('user_id') ?? 0);
        if ($userId < 1) {
            return;
        }

        $user = $this->userRepo->findSessionUser($userId);
        if ($user === null || $user['status'] !== 'Active') {
            $_SESSION = [];
            if (session_status() === PHP_SESSION_ACTIVE) {
                session_regenerate_id(true);
            }
            Session::set('csrf_token', bin2hex(random_bytes(32)));
            Session::set('flash_error', 'Your session has ended. Please sign in again or contact administration.');
            return;
        }

        Session::set('user_role', (int)$user['role_id']);
        Session::set('user_name', $user['name']);
        Session::set('user_email', $user['email']);
    }

    /**
     * Hash user password securely and register account
     */
    public function register(array $data): array {
        if (!is_string($data['email'] ?? null) || !filter_var($data['email'], FILTER_VALIDATE_EMAIL)
            || !is_string($data['name'] ?? null) || trim($data['name']) === ''
            || !is_string($data['password'] ?? null) || strlen($data['password']) < 8
            || !preg_match('/^01[0125][0-9]{8}$/', $data['contact'] ?? '')) {
            return ['success' => false, 'error' => 'Enter a name, valid email, Egyptian mobile number, and password of at least 8 characters.'];
        }
        if ($this->userRepo->findByEmail($this->normalizeEmail($data['email']))) {
            return ['success' => false, 'error' => 'This email is already registered in our database.'];
        }

        // Hash using strong Bcrypt algorithm
        $data['password'] = password_hash($data['password'], PASSWORD_BCRYPT);
        $data['role_id'] = 2; // Default Customer role

        $userId = $this->userRepo->create($data);

        return [
            'success' => true,
            'user' => [
                'id' => $userId,
                'name' => $data['name'],
                'email' => $data['email'],
                'role_id' => 2
            ]
        ];
    }

    private function normalizeEmail(string $email): string {
        return strtolower(trim($email));
    }

    private function isLockedOut(string $email): bool {
        $stmt = $this->db->prepare('SELECT attempts, locked_until FROM login_attempts WHERE email = :email LIMIT 1');
        $stmt->execute(['email' => $email]);
        $record = $stmt->fetch(PDO::FETCH_ASSOC);

        if (!$record) {
            return false;
        }

        $attempts = (int)$record['attempts'];
        $lockedUntil = $record['locked_until'] !== null ? (int)$record['locked_until'] : 0;

        if ($attempts >= self::MAX_LOGIN_ATTEMPTS) {
            if (time() < $lockedUntil) {
                return true;
            }
            // Cooldown lock expired: Reset attempts
            $this->resetAttempts($email);
        }

        return false;
    }

    private function incrementAttempts(string $email): void {
        $stmt = $this->db->prepare('SELECT attempts FROM login_attempts WHERE email = :email LIMIT 1');
        $stmt->execute(['email' => $email]);
        $current = $stmt->fetchColumn();
        $attempts = ($current !== false ? (int)$current : 0) + 1;
        $lockedUntil = $attempts >= self::MAX_LOGIN_ATTEMPTS ? time() + self::LOCK_TIME_SECONDS : null;

        $upsert = $this->db->prepare(
            'INSERT INTO login_attempts (email, attempts, locked_until) VALUES (:email, :attempts, :locked_until)
             ON DUPLICATE KEY UPDATE attempts = :attempts_upd, locked_until = :locked_until_upd'
        );
        $upsert->execute([
            'email' => $email,
            'attempts' => $attempts,
            'locked_until' => $lockedUntil,
            'attempts_upd' => $attempts,
            'locked_until_upd' => $lockedUntil,
        ]);
    }

    private function resetAttempts(string $email): void {
        $stmt = $this->db->prepare('DELETE FROM login_attempts WHERE email = :email');
        $stmt->execute(['email' => $email]);
    }
}
