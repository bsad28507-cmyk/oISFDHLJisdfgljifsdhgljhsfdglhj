module.exports = {
    name: 'userUpdate',
    execute(before, after) { return require('../utils/previousNames').trackUserUpdate(before, after); }
};
