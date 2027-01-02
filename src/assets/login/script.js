document.getElementById('loginForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const passwordError = document.getElementById('passwordError');
    const password = document.getElementById('password').value.trim();
    passwordError.textContent = '';

    try {
        const response = await fetch('./login/authenticate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                password
            })
        });

        const { success, status, message } = await response.json();
        if (!success) {
            passwordError.textContent = status === 401
                ? '⚠️ 密码不正确，请重新输入。'
                : '⚠️ 登录失败，请稍后重试。';
            throw new Error(`Login failed with status ${status}: ${message}`);
        }

        window.location.href = './panel';
    } catch (error) {
        console.error('Login error:', error.message || error);
    }
});

document.getElementById('togglePassword').addEventListener('click', function () {
    const passwordInput = document.getElementById('password');
    const isPassword = passwordInput.type === 'password';
    passwordInput.type = isPassword ? 'text' : 'password';
    this.textContent = isPassword ? 'visibility_off' : 'visibility';
});
