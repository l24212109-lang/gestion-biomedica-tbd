async function api(url, body) {
    const esFormData = body instanceof FormData;

    const opciones = body === undefined
        ? {}
        : {
            method: 'POST',
            headers: esFormData ? {} : { 'Content-Type': 'application/json' },
            body: esFormData ? body : JSON.stringify(body)
        };

    const respuesta = await fetch(url, opciones);

    if (respuesta.status === 401) {
        location.assign('/login');
        throw new Error('Inicia sesión');
    }

    const datos = await respuesta.json();

    if (!respuesta.ok) {
        throw new Error(datos.error || 'Ocurrió un error');
    }

    return datos;
}

function el(tag, texto) {
    const elemento = document.createElement(tag);
    if (texto !== undefined) {
        elemento.textContent = texto;
    }
    return elemento;
}

function aviso(texto, tipo = 'ok') {
    const caja = document.getElementById('aviso');
    if (!caja) return;
    caja.textContent = texto;
    caja.className = '';
    caja.classList.add('aviso', tipo === 'error' ? 'aviso-error' : 'aviso-ok');
}

async function iniciar() {
    const respuestaMenu = await fetch('/navbar.html');

    if (respuestaMenu.redirected) {
        location.assign('/login');
        return;
    }

    document.getElementById('navbar').innerHTML =
        await respuestaMenu.text();

    const usuario = await api('/tipo-usuario');

    const roles = {
        admin: 'Control escolar',
        docente: 'Docente',
        servicio_social: 'Responsable de servicio social',
        alumno: 'Alumno'
    };

    const estadoSesion = document.getElementById('estado-sesion');
    if (estadoSesion) {
        estadoSesion.textContent =
            'Usuario: ' + usuario.nombre_usuario +
            ' | Rol: ' + (roles[usuario.tipo_usuario] || usuario.tipo_usuario);
    }

    const buscarLink = document.getElementById('buscar-link');
    if (buscarLink && usuario.tipo_usuario === 'alumno') {
        buscarLink.hidden = true;
    }

    if (typeof iniciarPanel === 'function') {
        await iniciarPanel(usuario);
    }
}

window.addEventListener('DOMContentLoaded', () => {
    iniciar().catch(error => aviso(error.message, 'error'));
});