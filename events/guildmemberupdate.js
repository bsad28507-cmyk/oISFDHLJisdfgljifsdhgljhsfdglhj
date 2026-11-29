module.exports = {
    name: 'guildMemberUpdate',
    execute(oldMember, member) {
        require('../utils/previousNames').trackMemberUpdate(oldMember, member);
        return require('../utils/antiraid').stripRank(member);
    }
};
