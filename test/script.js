document.addEventListener('DOMContentLoaded', () => {
    const tombol = document.getElementById('tombol');
    const pesan = document.getElementById('pesan');

    tombol.addEventListener('click', () => {
        pesan.textContent = 'Tombol diklik! 🎉';
        pesan.classList.remove('hidden');
    });
});