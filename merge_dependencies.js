const fs = require('fs');

const userPkg = process.argv[2] + '/package.json';

const pkg1 = JSON.parse(fs.readFileSync('package.json', 'utf-8'));
const pkg2 = JSON.parse(fs.readFileSync(userPkg, 'utf-8'));

pkg1.dependencies = {
    ...pkg1.dependencies,
    ...pkg2.dependencies,
};

fs.writeFileSync(userPkg, JSON.stringify(pkg1) + '\n');

console.log('Dependencies merged successfully.');